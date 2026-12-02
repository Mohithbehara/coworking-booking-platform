from uuid import uuid4

from fastapi.testclient import TestClient
from sqlalchemy import text

from main import app, engine


def test_signup_and_login():
    email = f"signup-{uuid4().hex}@example.test"
    password = "signup-test-password"
    payload = {"name": "  New Member  ", "email": f" {email.upper()} ", "password": password}
    with TestClient(app) as client:
        try:
            assert client.post("/signup", json={**payload, "password": "short"}).status_code == 422
            created = client.post("/signup", json=payload)
            assert created.status_code == 201, created.text
            member = created.json()
            assert member == {"id": member["id"], "name": "New Member", "email": email}
            assert "HttpOnly" in created.headers["set-cookie"]
            assert client.get("/session").json()["member"] == member
            assert client.post("/signup", json={**payload, "email": email}).status_code == 409
            assert client.delete("/session").status_code == 204
            assert client.get("/session").status_code == 401
            assert client.post("/session", json={"email": email, "password": "wrong"}).status_code == 401
            assert client.post("/session", json={"email": email.upper(), "password": password}).json() == member
        finally:
            with engine.begin() as connection:
                connection.execute(text("DELETE FROM members WHERE email = :email"), {"email": email})
