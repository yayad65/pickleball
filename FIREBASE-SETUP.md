# Setting up the free Firebase project

Checked against Firebase's official docs on 2026-12-05. Steps marked **(not confirmed)** were not
spelled out in the docs; the console may word them a little differently.

Rule for the whole setup: **use your personal Google account in the Firebase console, and never
add a billing account.** The free plan (Spark) needs no payment method; Firebase says a project
moves to the paid plan (Blaze) only if a Cloud Billing account is linked to it, or Google Cloud
services such as Cloud Run are used in it.

## Part 1: in the Firebase console (your browser, about 10 minutes)

1. **Create the project.** Go to https://console.firebase.google.com/ and sign in with your
   personal Google account. Click **Add project** (or "Create a project").
   - Name it, for example `pickleball`. Click the **Edit** icon under the name if you want to choose
     the project ID yourself. The ID becomes the web address (`<project-id>.web.app`) and **can't be
     changed later**.
   - Gemini (AI assistance): optional, not needed. Google Analytics: optional, not needed; you can
     switch it off on this screen.
   - Click **Create project**.
2. **Register the website.** On the project overview page, click the **Web** icon (`</>`). Give it
   a nickname (only you see it, e.g. `pickleball-web`) and click **Register app**.
   Then open **Project settings** (gear icon, top of the left panel) > **General** > **Your apps**,
   pick the app, choose **Config**, and copy the block that starts `const firebaseConfig = {`.
   These values are not secret; paste them back to Claude.
3. **Create the database.** Left panel: **Databases & Storage** > **Firestore** > **Create
   database**.
   - If it asks for an edition, pick **Standard** (its free allowance is the one we checked:
     50,000 reads and 20,000 writes a day). **(not confirmed that the screen asks)**
   - Location: pick one in the United States.
   - Mode: choose **Production mode** (it blocks everything until our rules are deployed). Do
     **not** choose Test mode: the docs say it "allows anyone to read and overwrite your data".
   - Click **Create**.
4. **Turn on Google sign-in.** Left panel: **Security** > **Authentication** > **Sign-in method**
   tab > **Google** > enable it > **Save**. (If it asks for a support email, pick yours.
   **(not confirmed)**)
5. **Check the allowed web addresses.** Authentication > **Settings** > **Authorized domains**
   **(menu path not confirmed)**. Make sure both `<project-id>.web.app` and
   `<project-id>.firebaseapp.com` are listed; if `web.app` is missing, click **Add domain** and add
   it. (Checked on this project 2026-12-05: `localhost`, `firebaseapp.com` and `web.app` were all
   listed by default once Google sign-in was turned on.)
6. **Add the two first owners (you and your father).** This is the only time you use the console
   for people. Firestore > **Data** tab > **Start collection** **(button label not confirmed)**:
   - Collection ID: `access`
   - Document ID: the person's Google email, **all lower case** (e.g. `dad@gmail.com`)
   - Field: `role`, type **string**, value `owner`.
   - Save, then **Add document** in the `access` collection for the second owner.
   - Everyone else is added **in the app** by an owner: **Setup > App > Manage who has access**.
     Roles there: **Owner** (edits and manages access), **Editor** (can change the league),
     **Viewer** (can look). An owner can't change or remove their own record, so the league can
     never be left with no owner. Changes apply the next time that person opens the app.

## Part 2: on this PC (Claude can do these with you)

7. Claude puts your config into `firebase-config.js` and your project ID into `.firebaserc`, and
   rebuilds the site.
8. Sign the Firebase command-line tool in to your account. It opens your browser to sign in
   (Claude never handles your password). From `E:\Workspace\Personal\pickleball`:

   ```powershell
   .\tests\node_modules\.bin\firebase.cmd login
   ```

9. Publish the website and the security rules together (the docs' form is
   `--only hosting,firestore`):

   ```powershell
   .\tests\node_modules\.bin\firebase.cmd deploy --only hosting,firestore
   ```

9b. **Allow Google sign-in to return to the site** (needed once; without it sign-in shows
    "Error 400: redirect_uri_mismatch"). The app signs in through its own address, which
    Firebase's redirect best-practices page says needs
    `https://<project-id>.web.app/__/auth/handler` on the OAuth client's redirect list.
    Google Cloud console > **Google Auth Platform > Clients**
    (`https://console.cloud.google.com/auth/clients`, pick the project) > click the **Web
    application** client (its Client ID matches Firebase > Authentication > Sign-in method >
    Google > Web SDK configuration) > under **Authorized JavaScript origins** add
    `https://<project-id>.web.app`, under **Authorized redirect URIs** add
    `https://<project-id>.web.app/__/auth/handler` (keep the existing entries) > Save. Google says
    changes take 5 minutes to a few hours. (Button labels not confirmed.)
10. Open `https://<project-id>.web.app` on a phone and sign in. Then move the existing league:
    on the **old** site (`yayad65.github.io/pickleball`) your father taps **Setup > Backup > Save
    backup**; on the **new** site, as an owner or editor, **Setup > App > Restore** and picks
    that file.
11. Claude checks the live site sends the "don't cache the pages" header (the local test emulator
    didn't), so phones pick up updates.

## Not done yet, on purpose

- The old GitHub Pages site keeps working. Pointing it at the new address, and changing the
  "Reply page" setting in the RSVP Google Sheet, are your father's calls.
- Nothing has been pushed to your father's GitHub repo.
