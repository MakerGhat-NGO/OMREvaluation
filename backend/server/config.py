"""All settings come from environment variables so the same code runs on a laptop and on Azure."""
import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = Path(os.environ.get("OMR_DATA_DIR", BACKEND_DIR / "data"))


def _first_existing(*paths):
    """First path that exists; otherwise the first non-empty one."""
    candidates = [Path(p) for p in paths if p]
    for p in candidates:
        if p.is_dir():
            return p
    return candidates[0]


def _whole_number(name, default):
    """A whole number of 0 or more from the environment. A typo falls back to the default: a setting
    that only tunes the log should not stop the app from starting."""
    try:
        return max(0, int(os.environ.get(name, "").strip() or default))
    except ValueError:
        return default


class Settings:
    # Database. Default is a SQLite file for laptops and the pilot. On Azure, set DATABASE_URL to the
    # Azure SQL connection URL described in docs/AZURE_SETUP.md.
    DATABASE_URL = os.environ.get("DATABASE_URL") or f"sqlite:///{DATA_DIR / 'omr.db'}"

    # Sheet images. Local folder by default; Azure Blob Storage when AZURE_STORAGE_ACCOUNT_URL is set.
    STORAGE_ROOT = Path(os.environ.get("OMR_STORAGE_ROOT", DATA_DIR / "sheets"))
    AZURE_STORAGE_ACCOUNT_URL = os.environ.get("AZURE_STORAGE_ACCOUNT_URL", "")
    AZURE_STORAGE_CONTAINER = os.environ.get("AZURE_STORAGE_CONTAINER", "omr-sheets")

    # Sign-in. On Azure App Service, built-in authentication puts the signed-in user in a request header.
    # On a laptop, set DEV_USER_EMAIL to act as that user without any sign-in.
    ADMIN_EMAILS = {e.strip().lower() for e in os.environ.get("ADMIN_EMAILS", "").split(",") if e.strip()}
    DEV_USER_EMAIL = os.environ.get("DEV_USER_EMAIL", "").strip().lower()

    # Built React page. The deploy workflow copies frontend/build into backend/static_site.
    STATIC_DIR = _first_existing(os.environ.get("OMR_STATIC_DIR"), BACKEND_DIR / "static_site",
                                 BACKEND_DIR.parent / "frontend" / "build")

    TEMPLATE_PATH = Path(os.environ.get("OMR_TEMPLATE", BACKEND_DIR / "template.json"))
    MAX_UPLOAD_BYTES = int(os.environ.get("OMR_MAX_UPLOAD_MB", "25")) * 1024 * 1024
    SECRET_KEY = os.environ.get("SECRET_KEY", "dev-only-not-secret")

    # The IGNITE additions: school details on a batch, correcting a reading, Submit, skills and
    # hands-on scores. Off unless IGNITE_ENABLED is set, so this code can be deployed without
    # changing what anyone sees; the new columns stay empty until it is turned on.
    IGNITE_ENABLED = os.environ.get("IGNITE_ENABLED", "").strip().lower() in ("1", "true", "yes", "on")

    # IGNITE: "Get from Google Drive" on the Check page. The page signs the person in to Google itself and
    # reads Drive with that person's own access, so the server keeps no Google secret: GOOGLE_CLIENT_ID is
    # the public OAuth client id (docs/GOOGLE_DRIVE_SETUP.md). The button shows only when it is set.
    GOOGLE_CLIENT_ID = os.environ.get("GOOGLE_CLIENT_ID", "").strip()
    # For trying the button on a laptop without Google: the address of backend/dev/fake_google.py, such as
    # http://localhost:8790. Only a localhost address is used; anything else is ignored.
    GOOGLE_FAKE_URL = os.environ.get("GOOGLE_FAKE_URL", "").strip().rstrip("/")

    # The activity log (docs/ACTIVITY_LOG.md): who did what and when. On from the day it is deployed;
    # ACTIVITY_LOG_ENABLED=0 (or false, no, off) stops it writing new rows. ACTIVITY_SESSION_MINUTES is how long
    # someone must be quiet before the next visit is written as a new sign-in.
    ACTIVITY_LOG_ENABLED = os.environ.get("ACTIVITY_LOG_ENABLED", "").strip().lower() not in ("0", "false", "no", "off")
    ACTIVITY_SESSION_MINUTES = _whole_number("ACTIVITY_SESSION_MINUTES", 30)


settings = Settings()
