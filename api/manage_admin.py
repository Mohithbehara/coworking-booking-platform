"""Grant or revoke admin access for an existing account from the operator terminal."""
import argparse
import os

from sqlalchemy import create_engine, text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("grant", "revoke"))
    parser.add_argument("email")
    args = parser.parse_args()
    role = "admin" if args.action == "grant" else "user"
    email = args.email.strip().lower()
    engine = create_engine(os.environ["DATABASE_URL"])
    with engine.begin() as connection:
        updated = connection.execute(text("""
            UPDATE members SET role = CAST(:role AS member_role) WHERE email = :email RETURNING email
        """), {"role": role, "email": email}).scalar_one_or_none()
        if updated is None:
            parser.error("No account with that email. Create the account first.")
    print(f"{updated} now has the {role} role.")


if __name__ == "__main__":
    main()
