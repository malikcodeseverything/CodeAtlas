"""Guards for a local-only API: trusted hosts, cross-site write protection, rate limits and upload slots."""
import os
import threading
import time
from collections import deque
from starlette.responses import JSONResponse

REQUEST_HEADER = 'X-CodeAtlas-Request'
UNSAFE_METHODS = {'POST', 'PUT', 'PATCH', 'DELETE'}


def _list(name: str, default: str) -> list[str]:
    raw = os.getenv(name)
    items = [item.strip() for item in (default if raw is None else raw).split(',')]
    items = [item for item in items if item]
    if '*' in items:
        raise ValueError(f'{name} cannot contain "*"; list the local hosts or origins explicitly.')
    return items


def allowed_hosts() -> list[str]:
    """Host headers the API answers. Anything else is rejected, which blocks DNS rebinding."""
    return _list('CODEATLAS_ALLOWED_HOSTS', '127.0.0.1,localhost')


def allowed_origins() -> list[str]:
    """Browser origins allowed to call the API: the local Vite frontend."""
    return _list('CODEATLAS_ALLOWED_ORIGINS', 'http://127.0.0.1:5173,http://localhost:5173')


class CrossSiteGuard:
    """Reject state-changing requests that did not come from the CodeAtlas frontend.

    A custom header cannot be sent cross-site without a CORS preflight, and the preflight fails for other
    origins. Origin and Sec-Fetch-Site are checked as well when the browser sends them."""

    def __init__(self, app, origins: list[str]):
        self.app = app
        self.origins = set(origins)

    async def __call__(self, scope, receive, send):
        if scope['type'] == 'http' and scope['method'] in UNSAFE_METHODS:
            headers = {key.decode('latin-1').lower(): value.decode('latin-1') for key, value in scope['headers']}
            reason = None
            if headers.get(REQUEST_HEADER.lower()) != '1':
                reason = 'Request rejected: it did not come from the CodeAtlas app.'
            elif headers.get('sec-fetch-site') == 'cross-site':
                reason = 'Request rejected: cross-site requests are not allowed.'
            elif 'origin' in headers and headers['origin'] not in self.origins:
                reason = 'Request rejected: origin not allowed.'
            if reason:
                await JSONResponse({'detail': reason}, status_code=403)(scope, receive, send)
                return
        await self.app(scope, receive, send)


class RateLimiter:
    """In-memory sliding windows. Counts reset when the API restarts."""

    def __init__(self):
        self._events: dict[str, deque] = {}
        self._lock = threading.Lock()

    def check(self, rules: list[tuple[str, int, float]]) -> int:
        """rules: (bucket, limit, window seconds). Records the request only if every rule allows it.
        Returns 0 when allowed, otherwise the seconds to wait."""
        now = time.monotonic()
        with self._lock:
            wait = 0
            for bucket, limit, window in rules:
                events = self._events.setdefault(bucket, deque())
                while events and now - events[0] >= window:
                    events.popleft()
                if len(events) >= limit:
                    wait = max(wait, int(window - (now - events[0])) + 1)
            if wait:
                return wait
            for bucket, _, _ in rules:
                self._events[bucket].append(now)
            return 0

    def reset(self):
        with self._lock:
            self._events.clear()


class Slots:
    """Counts work in progress, such as uploads being parsed, against a configurable maximum."""

    def __init__(self):
        self.active = 0
        self._lock = threading.Lock()

    def try_acquire(self, limit: int) -> bool:
        with self._lock:
            if self.active >= limit:
                return False
            self.active += 1
            return True

    def release(self):
        with self._lock:
            self.active = max(0, self.active - 1)


limiter = RateLimiter()
upload_slots = Slots()
