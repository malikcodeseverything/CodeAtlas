import pytest
from fastapi.testclient import TestClient
from backend.app import security

# Tests call the API the way the local frontend does: on 127.0.0.1, with the CodeAtlas request header.
# A test that needs another host or no header passes base_url or headers explicitly.
LOCAL_HEADERS = {security.REQUEST_HEADER: '1'}
_original_init = TestClient.__init__


def _local_client(self, app, base_url='http://127.0.0.1', *args, headers=None, **kwargs):
    _original_init(self, app, base_url, *args, headers=dict(LOCAL_HEADERS) if headers is None else headers, **kwargs)


TestClient.__init__ = _local_client


@pytest.fixture(autouse=True)
def fresh_limits():
    """Rate-limit windows and upload slots are process-wide, so each test starts from zero."""
    security.limiter.reset()
    security.upload_slots.active = 0
    yield
    security.limiter.reset()
    security.upload_slots.active = 0
