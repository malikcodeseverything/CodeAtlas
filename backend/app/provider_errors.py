"""Safe, actionable provider errors without echoing SDK payloads or credentials."""
from langchain_core.exceptions import (
    ModelAuthenticationError, ModelPermissionDeniedError, ModelNotFoundError,
    ModelRateLimitError, ModelTimeoutError, ModelConnectionError, ModelAPIError,
)


def provider_failure(error):
    if isinstance(error, ModelNotFoundError):
        return 503, ('The configured Gemini model is unavailable for this API key. '
                     'Set GEMINI_MODEL in .env to a supported model, then restart the API. '
                     'The current default is gemini-3.5-flash-lite.')
    if isinstance(error, (ModelAuthenticationError, ModelPermissionDeniedError)):
        return 503, ('Gemini rejected the API credentials or project permissions. '
                     'Check GOOGLE_API_KEY and model access in Google AI Studio, then restart the API.')
    if isinstance(error, ModelRateLimitError):
        return 429, ('Gemini quota or rate limit reached. Check your project usage in Google AI Studio '
                     'and wait for the limit to reset before retrying. Your saved conversation is unchanged.')
    if isinstance(error, (ModelTimeoutError, TimeoutError)):
        return 504, 'Gemini took too long to respond. Your saved conversation is unchanged; retry later.'
    if isinstance(error, ModelConnectionError):
        return 503, 'Cannot connect to Gemini. Check your internet connection and retry.'
    if isinstance(error, ModelAPIError):
        return 503, ('Gemini is temporarily unavailable or under high demand. '
                     'Your saved conversation is unchanged; retry later or select another supported GEMINI_MODEL in .env and restart the API.')
    return None
