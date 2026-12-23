"""Every REST error has the same shape: {"error": {"code", "message"}} (CONTRACTS.md section 0)."""

import logging

import asyncpg
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.exceptions import HTTPException

log = logging.getLogger(__name__)

DB_ERRORS = (OSError, asyncpg.PostgresError, asyncpg.InterfaceError)


class Refused(Exception):
    """The request can't be done, for a reason the caller should read. Becomes the HTTP answer."""

    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status = status
        self.code = code


def error_response(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"error": {"code": code, "message": message}})


def first_problem(exc: ValidationError | RequestValidationError) -> str:
    """One readable line, e.g. 'drivers.0.lat: Input should be less than or equal to 90'."""
    problem = exc.errors()[0]
    where = ".".join(str(part) for part in problem["loc"] if part != "body")
    return f"{where}: {problem['msg']}" if where else problem["msg"]


async def _on_invalid_request(_: Request, exc: RequestValidationError) -> JSONResponse:
    return error_response(422, "invalid_request", first_problem(exc))


async def _on_http_error(_: Request, exc: HTTPException) -> JSONResponse:
    return error_response(exc.status_code, "http_error", str(exc.detail))


async def _on_refused(_: Request, exc: Refused) -> JSONResponse:
    return error_response(exc.status, exc.code, str(exc))


async def _on_db_error(request: Request, exc: Exception) -> JSONResponse:
    log.error("Database error on %s %s: %r", request.method, request.url.path, exc)
    return error_response(503, "database_unavailable", "The database is not answering. Try again in a moment.")


def add_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(RequestValidationError, _on_invalid_request)
    app.add_exception_handler(HTTPException, _on_http_error)
    app.add_exception_handler(Refused, _on_refused)
    for db_error in DB_ERRORS:
        app.add_exception_handler(db_error, _on_db_error)
