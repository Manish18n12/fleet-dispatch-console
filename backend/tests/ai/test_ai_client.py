"""LLM client: cache, retry, fallback, time limits and key safety."""

import asyncio
import json
import logging

import httpx
import pytest

from app.services.ai.client import LLMClient, LLMUnavailable
from app.services.ai.config import LLMSettings

ASK = [{"role": "user", "content": "hello"}]
KEYS = {"GROQ_API_KEY": "fake-groq-key", "GEMINI_API_KEY": "fake-gemini-key"}


def failure(status: int, **headers: str) -> httpx.Response:
    return httpx.Response(status, headers=headers, json={"error": {"message": "nope"}})


@pytest.mark.asyncio
async def test_groq_is_asked_first_with_temperature_zero(fake, reply_with):
    fake.script(reply_with["text"]("hi"))
    reply = await fake.client().complete(ASK)
    assert (reply.text, reply.provider, reply.model) == ("hi", "groq", "openai/gpt-oss-120b")
    assert fake.bodies()[0]["temperature"] == 0
    assert fake.requests[0].headers["authorization"] == "Bearer fake-groq-key"


@pytest.mark.asyncio
async def test_same_request_is_answered_from_the_cache(fake, reply_with):
    fake.script(reply_with["text"]("hi"), reply_with["text"]("other"))
    client = fake.client()
    first, again = await client.complete(ASK), await client.complete(ASK)
    assert (first.from_cache, again.from_cache, again.text) == (False, True, "hi")
    other = await client.complete([{"role": "user", "content": "different"}])
    assert other.text == "other" and len(fake.requests) == 2


@pytest.mark.asyncio
async def test_cache_folder_survives_a_restart_and_a_broken_file(fake, reply_with, tmp_path):
    env = KEYS | {"LLM_CACHE_DIR": str(tmp_path / "cache")}
    fake.script(reply_with["text"]("hi"), reply_with["text"]("fresh"))
    await fake.client(env).complete(ASK)
    assert (await fake.client(env).complete(ASK)).from_cache
    [file] = (tmp_path / "cache").iterdir()
    assert "fake-groq-key" not in file.read_text()
    file.write_text('{"half')
    assert (await fake.client(env).complete(ASK)).text == "fresh"


@pytest.mark.asyncio
async def test_failures_are_not_cached_and_forget_drops_a_reply(fake, reply_with):
    client = fake.client({"GROQ_API_KEY": "k"})
    fake.script(failure(400), reply_with["text"]("hi"), reply_with["text"]("better"))
    with pytest.raises(LLMUnavailable):
        await client.complete(ASK)
    reply = await client.complete(ASK)
    client.forget(reply)
    assert (await client.complete(ASK)).text == "better"


@pytest.mark.asyncio
@pytest.mark.parametrize("problem", [failure(429, **{"retry-after": "2"}), failure(503), httpx.ReadTimeout("slow")])
async def test_one_retry_on_429_5xx_and_timeout(fake, reply_with, problem):
    fake.script(problem, reply_with["text"]("hi"))
    assert (await fake.client().complete(ASK)).provider == "groq"
    assert fake.hosts() == ["groq", "groq"]
    assert fake.sleeps == ([2.0] if getattr(problem, "status_code", 0) == 429 else [1.0])


@pytest.mark.asyncio
async def test_long_retry_after_is_not_waited_for(fake, reply_with):
    client = fake.client()
    fake.script(failure(429, **{"retry-after": "600"}), reply_with["text"]("from gemini"), reply_with["text"]("again"))
    assert (await client.complete(ASK)).provider == "gemini"
    # Groq said 600 s, so the next request does not even try it.
    await client.complete([{"role": "user", "content": "two"}])
    assert fake.hosts() == ["groq", "gemini", "gemini"] and fake.sleeps == []
    fake.now += 601
    fake.script(reply_with["text"]("groq is back"))
    assert (await client.complete([{"role": "user", "content": "three"}])).provider == "groq"


@pytest.mark.asyncio
async def test_a_long_max_wait_lets_the_comparison_run_wait_for_quota(fake, reply_with):
    fake.script(failure(429, **{"retry-after": "40"}), reply_with["text"]("hi"))
    client = fake.client({"GROQ_API_KEY": "k", "LLM_MAX_WAIT_S": "65", "LLM_TOTAL_TIMEOUT_S": "180"})
    assert (await client.complete(ASK)).text == "hi"
    assert fake.sleeps == [40.0]


@pytest.mark.asyncio
async def test_bad_key_moves_to_gemini_without_a_retry(fake, reply_with):
    fake.script(failure(401), reply_with["text"]("hi"))
    assert (await fake.client().complete(ASK)).model == "gemini-3.5-flash-lite"
    assert fake.hosts() == ["groq", "gemini"]
    assert "reasoning_effort" not in fake.bodies()[1]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "reply",
    [
        httpx.Response(200, text="<html>"),
        httpx.Response(200, json=[]),
        httpx.Response(200, json={"choices": []}),
        httpx.Response(200, json={"choices": [{"message": {"content": ""}}]}),
        httpx.Response(200, json={"choices": [{"finish_reason": "length", "message": {"content": "D00"}}]}),
        httpx.Response(200, json={"choices": [{"message": {"tool_calls": [{"function": {}}]}}]}),
    ],
)
async def test_unusable_replies_count_as_failures(fake, reply):
    fake.script(reply)
    with pytest.raises(LLMUnavailable):
        await fake.client({"GROQ_API_KEY": "k"}).complete(ASK)


@pytest.mark.asyncio
async def test_no_key_means_no_network_call(fake):
    with pytest.raises(LLMUnavailable):
        await fake.client({"GROQ_API_KEY": "  ", "GEMINI_API_KEY": ""}).complete(ASK)
    assert fake.requests == []


@pytest.mark.asyncio
async def test_time_limits_really_stop_a_hanging_provider():
    async def hang(_: httpx.Request) -> httpx.Response:
        await asyncio.sleep(60)
        raise AssertionError("not reached")

    async def no_sleep(_: float) -> None:
        return None

    for limits in ({"LLM_TIMEOUT_S": "0.05"}, {"LLM_TOTAL_TIMEOUT_S": "0.05"}):
        http = httpx.AsyncClient(transport=httpx.MockTransport(hang))
        client = LLMClient(LLMSettings.from_env(KEYS | limits), http=http, sleep=no_sleep)
        async with asyncio.timeout(3):
            with pytest.raises(LLMUnavailable):
                await client.complete(ASK)


@pytest.mark.asyncio
async def test_keys_never_reach_the_log_or_repr(fake, caplog):
    caplog.set_level(logging.DEBUG)
    env = {"GROQ_API_KEY": "secret\nkey", "GEMINI_API_KEY": "sécret"}
    fake.script(httpx.LocalProtocolError("Illegal header value b'Bearer secret'"), failure(401), failure(401))
    with pytest.raises(LLMUnavailable):
        await fake.client(env).complete(ASK)
    assert "secret" not in caplog.text and "sécret" not in caplog.text
    assert "secret" not in repr(LLMSettings.from_env(env))


@pytest.mark.asyncio
async def test_tool_history_is_adapted_to_each_provider(fake, reply_with):
    fake.script(reply_with["tool"]("list_zones"), failure(400), reply_with["text"]("done"))
    client = fake.client()
    first = await client.complete(ASK)
    assert "reasoning" not in first.message
    history = [*ASK, first.message, {"role": "tool", "tool_call_id": "call_list_zones", "content": "[]"}]
    await client.complete(history)
    _, to_groq, to_gemini = fake.bodies()
    assert "extra_content" not in to_groq["messages"][1]["tool_calls"][0]
    signature = to_gemini["messages"][1]["tool_calls"][0]["extra_content"]["google"]["thought_signature"]
    assert signature == "skip_thought_signature_validator"


@pytest.mark.asyncio
async def test_gemini_signature_goes_back_to_gemini_but_not_to_groq(fake, reply_with):
    call = {"id": "1", "function": {"name": "list_zones", "arguments": "{}"}, "extra_content": {"google": {"x": "sig"}}}
    signed = {"role": "assistant", "content": None, "tool_calls": [call]}
    fake.script(failure(400), reply_with["text"]("ok"))
    await fake.client().complete([*ASK, signed])
    to_groq, to_gemini = (body["messages"][1]["tool_calls"][0] for body in fake.bodies())
    assert "extra_content" not in to_groq and to_gemini["extra_content"] == {"google": {"x": "sig"}}


@pytest.mark.asyncio
async def test_json_schema_is_sent_as_strict_structured_output(fake, reply_with):
    fake.script(reply_with["json"]({"a": 1}))
    reply = await fake.client().complete(ASK, json_schema={"type": "object"})
    assert json.loads(reply.text) == {"a": 1}
    assert fake.bodies()[0]["response_format"]["json_schema"]["strict"] is True


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, ["groq", "gemini"]),
        ("", ["groq", "gemini"]),
        (" , ", ["groq", "gemini"]),
        ("groq", ["groq"]),
        ("gemini, GROQ ,gemini", ["gemini", "groq"]),
        ("groq,secret-pasted-key", ["groq"]),
        ("secret-pasted-key", ["groq", "gemini"]),
    ],
)
def test_llm_providers_picks_and_orders_the_providers(caplog, value, expected):
    settings = LLMSettings.from_env(KEYS if value is None else KEYS | {"LLM_PROVIDERS": value})
    assert [provider.name for provider in settings.providers] == expected
    assert ("unknown name" in caplog.text) == ("secret" in (value or ""))
    assert "secret" not in caplog.text and KEYS["GROQ_API_KEY"] not in caplog.text


@pytest.mark.asyncio
async def test_with_only_groq_allowed_gemini_never_answers(fake):
    fake.script(httpx.Response(401))
    with pytest.raises(LLMUnavailable):
        await fake.client(KEYS | {"LLM_PROVIDERS": "groq"}).complete([{"role": "user", "content": "hi"}])
    assert fake.hosts() == ["groq"]


@pytest.mark.asyncio
async def test_the_wait_that_gemini_writes_into_its_message_is_used(fake, reply_with):
    message = "You exceeded your current quota.\nPlease retry in 52.19626422s."
    fake.script(httpx.Response(429, json=[{"error": {"message": message}}]), reply_with["text"]("hi"))
    env = {"GEMINI_API_KEY": "k", "LLM_MAX_WAIT_S": "90", "LLM_TOTAL_TIMEOUT_S": "190"}
    assert (await fake.client(env).complete(ASK)).text == "hi"
    assert fake.sleeps == [52.19626422]
