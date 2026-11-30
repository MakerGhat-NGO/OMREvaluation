# Get from Google Drive: setting it up

On the Check page, a fellow can paste the link of a Google Drive folder (or of one file) instead of
downloading the scans and choosing them again. The PDFs, JPGs and PNGs come into the list, and the
check goes on as it always does.

It is part of the IGNITE additions, so it shows only when `IGNITE_ENABLED` is on **and** a Google client
id is set (below). Until then nothing on the page changes.

## How it works, in short

- The page signs the fellow in to Google (a small Google window) and reads Drive **with the fellow's own
  access**. A folder the fellow cannot open in Drive cannot be read here either.
- The page checks that the Google account is the same email the fellow signs in to the app with. If it is
  another account, the page says so, takes the permission back and reads nothing. (This check is in the
  page, to be kind to people who pick the wrong account. The real limit is what Drive lets that account
  open.)
- The scans go from Google straight to the fellow's browser, then through the same shrinking and checking
  as any other file. Our server never sees the Google token and keeps no Google secret. The token lives in
  the page's memory only and is gone when the page is reloaded.
- The permission asked is read-only: "See and download all your Google Drive files"
  (`drive.readonly`). The app never changes, moves or deletes anything in Drive.
- One pull takes at most 150 files and 600 MB, looks 3 folders deep, and takes only PDF, JPG and PNG
  (Google Docs and the like are left out, and the page says which). Pressing the button again for the same
  folder takes only what is new.

## Set up the client id (about 15 minutes, once)

You need to be a Google Workspace admin of makerghat.org. Create these in a Google Cloud project that the
organisation owns, not in a personal one.

1. Open <https://console.cloud.google.com> signed in with the admin account. At the top, open the project
   list and press **New project**. Name it `MakerGhat OMR`. Next to **Location** press **Browse** and
   choose `makerghat.org`. If it is not in the list, this is not the Workspace admin account: sign out and
   use that one, because the "Internal" choice in step 3 exists only for a project inside the organisation.
   Press **Create** and switch to the new project.
2. Open **APIs & Services > Library**, find **Google Drive API** (it is listed under Google Workspace) and
   press **Enable**. Check that the project at the top is still `MakerGhat OMR`.
3. Open **Google Auth Platform** (it may still be called **APIs & Services > OAuth consent screen**).
   Press **Get started** and fill in:
   - App name: `MakerGhat OMR Tool`. User support email: your email.
   - Audience: **Internal**. This is the important one. Only accounts of makerghat.org can sign in, and
     Google does not ask for a review of the app (a review is needed only for apps open to everyone).
   - Contact email: your email. Agree and press **Create**.
4. Open **Data Access**, press **Add or remove scopes**, tick
   `.../auth/drive.readonly` ("See and download all your Google Drive files"), press **Update**, then
   **Save**.
5. Open **Clients** and press **Create client**:
   - Application type: **Web application**. Name: `OMR Tool`.
   - **Authorized JavaScript origins**: add the address people open the app at (for MakerGhat:
     `https://omr.makerghat.org`), and every other address that opens the app, such as its own
     `azurewebsites.net` address if anyone uses it. Give only the scheme and the host, with no path. To try the
     real Google on this PC before go-live, also add `http://localhost` and `http://localhost:<port>` for
     the port you start the app on (Google's page says to add both for local tests). Nothing else is needed:
     no redirect address.
   - Press **Create** and copy the **Client ID** (it ends in `.apps.googleusercontent.com`). It is not a
     secret: it is in every Google sign-in page. Ignore the client secret; the app does not use one.
6. **At go-live only**, when the IGNITE code is deployed and not before: in the Azure portal open the web
   app (`omr-makerghat`) > **Settings > Environment variables** and add an app setting `GOOGLE_CLIENT_ID`
   with the Client ID. Save; the app restarts. Set earlier, it changes nothing for people (the live app has
   no Drive code yet) and only restarts the app for no reason.
7. Open the app, go to **Check**, and the **Get from Google Drive** button is there. The first time,
   Google asks the fellow to allow reading Drive. Because the app is Internal there is no
   "unverified app" warning.

Optional: in the Admin console (admin.google.com) under **Security > Access and data control > API
controls > Manage Third-party app access** you can see the app, mark it as trusted, or restrict it to
some groups.

## When something goes wrong

| What the page says | What to do |
|---|---|
| The button is not there | `IGNITE_ENABLED` and `GOOGLE_CLIENT_ID` must both be set, then the app restarted. |
| Google shows `Error 400: origin_mismatch` | The address in the browser is not in the client's **Authorized JavaScript origins** (step 5). Add it. |
| Google shows `Error 403: org_internal` | The person is signing in with an account outside makerghat.org. |
| "Google Drive is not switched on for this app yet" | Enable the Google Drive API (step 2). |
| "Your browser blocked the Google window" | Allow pop-ups for the app's address, then press the button again. |
| "You signed in to Google as ... Use ..." | The wrong Google account was picked. Press the button again and choose the app's email. |
| "... cannot open this in Google Drive" | The folder is not shared with that email, or the link is wrong. Ask the owner to share it. |
| "The Google sign-in has run out" | The Google sign-in lasts about an hour. Press the button again. |

## Trying it without Google

`backend/dev/fake_google.py` is a stand-in for Google with made-up folders (from the test pictures). It
needs no account and sends nothing anywhere. In one window:

```powershell
cd backend
.venv\Scripts\python.exe dev\fake_google.py
```

In another, start the app pointed at it (the stand-in's address is used only when it is on this machine):

```powershell
cd backend
$env:IGNITE_ENABLED = '1'; $env:GOOGLE_FAKE_URL = 'http://localhost:8790'; $env:DEV_USER_EMAIL = 'you@makerghat.org'
.venv\Scripts\python.exe -m flask --app app run --port 8000
```

Open <http://localhost:8790> to see the links to paste. To try what goes wrong, type one of these in the
browser console of the app's page: `localStorage.standInGoogleAccount = 'someone.else@gmail.com'` (the
wrong account), `localStorage.standInGoogleTrouble = 'popup'` (or `'closed'`, `'denied'`, `'scope'`), and
`localStorage.clear()` to go back to normal.

The stand-in proves that the page and the checking work. It cannot prove Google's own side (the consent
screen, the permission window): that is tried once with the real client id, signed in as a fellow.

## Trying the real Google on this PC (before go-live)

With the Client ID from step 5, and `http://localhost:<port>` among the client's origins, the app on this PC
can talk to the real Google. Start it as above, but set `GOOGLE_CLIENT_ID` and leave `GOOGLE_FAKE_URL` out,
and set `DEV_USER_EMAIL` to the makerghat.org email you will sign in to Google with (the page checks that
the two are the same):

```powershell
cd backend
$env:IGNITE_ENABLED = '1'; $env:GOOGLE_CLIENT_ID = '<the Client ID>'; $env:DEV_USER_EMAIL = 'you@makerghat.org'
.venv\Scripts\python.exe -m flask --app app run --port 8000
```

Open <http://localhost:8000>, press **Get from Google Drive** and paste a folder you own. Use a made-up
batch and delete it afterwards: the sheets you check are stored in the local database.
