/**
 * Source files for the example project. The UI never shows hand-written analysis:
 * these files are zipped and uploaded, and the backend parses them like any upload.
 */
export const EXAMPLE_ARCHIVE = 'auth-service-example.zip';

export const exampleFiles: Record<string, string> = {
  'auth/tokens.py': `from jose import jwt

def verify_jwt_token(token: str) -> dict:
    payload = jwt.decode(token, PUBLIC_KEY, algorithms=["RS256"])
    return {"user_id": payload["sub"], "scopes": payload.get("scopes", [])}
`,
  'auth/session.py': `from fastapi import HTTPException
from .tokens import verify_jwt_token

def authenticate_user(token: str) -> dict:
    claims = verify_jwt_token(token)
    if not claims.get("user_id"):
        raise HTTPException(status_code=401, detail="Invalid token")
    return {"id": claims["user_id"], "scopes": claims["scopes"]}

def get_current_user(token: str) -> dict:
    return authenticate_user(token)

def require_admin(token: str) -> dict:
    user = get_current_user(token)
    if "admin" not in user["scopes"]:
        raise HTTPException(status_code=403, detail="Forbidden")
    return user
`,
  'api/routes.py': `from fastapi import APIRouter
from auth.session import authenticate_user, get_current_user, require_admin

router = APIRouter()

@router.get("/me")
def read_profile(token: str) -> dict:
    return get_current_user(token)

@router.post("/sessions")
def create_session(token: str) -> dict:
    user = authenticate_user(token)
    return {"user": user, "authenticated": True}

@router.delete("/users/{user_id}")
def delete_user(user_id: str, token: str) -> dict:
    admin = require_admin(token)
    return {"deleted": user_id, "actor": admin["id"]}
`,
  'tests/test_auth.py': `from auth.session import authenticate_user, get_current_user

def test_authenticate_user(valid_token):
    user = authenticate_user(valid_token)
    assert user["id"] == "user_123"

def test_current_user(valid_token):
    assert get_current_user(valid_token)["id"] == "user_123"
`,
  'services/health.py': `def health_check() -> dict:
    return {"status": "ok"}
`,
  'auth/__init__.py': '', 'api/__init__.py': '', 'tests/__init__.py': '', 'services/__init__.py': '',
};
