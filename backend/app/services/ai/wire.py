"""Turns our messages into the chat-completions JSON both providers accept, and checks what comes back."""

from dataclasses import dataclass
from typing import Any

from app.services.ai.config import Provider

# Gemini 3 refuses a tool call without its "thought signature". When Groq made the call there is none,
# and the Gemini docs give this value for history that came from another model.
NO_SIGNATURE = {"google": {"thought_signature": "skip_thought_signature_validator"}}


@dataclass(frozen=True)
class ToolCall:
    id: str
    name: str
    arguments: str  # JSON text written by the LLM, not checked yet


@dataclass(frozen=True)
class LLMReply:
    message: dict[str, Any]  # goes back into the conversation as it is
    provider: str
    model: str
    cache_key: str
    from_cache: bool = False

    @property
    def text(self) -> str:
        return (self.message.get("content") or "").strip()

    @property
    def tool_calls(self) -> list[ToolCall]:
        return [
            ToolCall(call["id"], call["function"]["name"], call["function"]["arguments"])
            for call in self.message.get("tool_calls", [])
        ]


def build_body(
    provider: Provider,
    messages: list[dict[str, Any]],
    tools: list[dict[str, Any]] | None,
    tool_choice: str,
    json_schema: dict[str, Any] | None,
) -> dict[str, Any]:
    body: dict[str, Any] = {
        "model": provider.model,
        "messages": [_message_for(provider, m) for m in messages],
        "temperature": 0,
        **provider.options,
    }
    if tools:
        body |= {"tools": tools, "tool_choice": tool_choice}
    if json_schema:
        body["response_format"] = {
            "type": "json_schema",
            "json_schema": {"name": "answer", "strict": True, "schema": json_schema},
        }
    return body


def _message_for(provider: Provider, message: dict[str, Any]) -> dict[str, Any]:
    if not message.get("tool_calls"):
        return message
    calls = [{k: v for k, v in call.items() if k != "extra_content"} for call in message["tool_calls"]]
    if provider.name == "gemini":
        signature = message["tool_calls"][0].get("extra_content") or NO_SIGNATURE
        calls[0] = calls[0] | {"extra_content": signature}  # only the first call of a step carries it
    return message | {"tool_calls": calls}


def parse_message(data: Any) -> dict[str, Any]:
    """The assistant message, with only the fields we use. Raises ValueError when the reply is not usable."""
    try:
        choice = data["choices"][0]
        raw = choice["message"]
        calls = [_parse_call(call, n) for n, call in enumerate(raw.get("tool_calls") or [])]
        content = raw.get("content")
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise ValueError("unexpected reply shape") from exc
    if choice.get("finish_reason") == "length":
        raise ValueError("reply was cut off")  # half an answer could end in half an ID
    if content is not None and not isinstance(content, str):
        raise ValueError("reply content is not text")
    if not calls and not (content or "").strip():
        raise ValueError("empty reply")
    message: dict[str, Any] = {"role": "assistant", "content": content}
    return message | {"tool_calls": calls} if calls else message


def _parse_call(call: dict[str, Any], position: int) -> dict[str, Any]:
    name, arguments = call["function"]["name"], call["function"].get("arguments") or "{}"
    if not isinstance(name, str) or not isinstance(arguments, str):
        raise TypeError("tool call is not text")
    parsed = {
        "id": str(call.get("id") or f"call_{position}"),
        "type": "function",
        "function": {"name": name, "arguments": arguments},
    }
    extra = call.get("extra_content")
    return parsed | {"extra_content": extra} if extra else parsed
