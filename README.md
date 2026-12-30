# Resolve TMS

Resolve is a local, multi-client ticket management system with the black glassmorphism interface. It needs Node.js 24 or later and has no package dependencies.

## Start Resolve

The app uses one sign-in page. An administrator enters the Support Console, while a client enters their own portal. Client accounts are issued by the administrator.

For a fresh local database, set `RESOLVE_ADMIN_EMAIL` and `RESOLVE_ADMIN_PASSWORD` in `.env`. Use a unique password of at least 12 characters. From this folder, run:

```powershell
node --env-file-if-exists=.env server.mjs --local
```

Open [Resolve at localhost](http://127.0.0.1:4317) and enter the admin credentials. Local mode persists in `data-demo/resolve.sqlite` for compatibility with the prior install. An existing local support account is promoted during upgrade so it can manage clients with its existing credentials. The public login shortcut has been removed. Initial admin credentials are used only until the database has an administrator.

## Add a client

1. In **Support Console → Clients → Add client**, enter the company, first project, client name and email, and GitHub repository URL. Leave branch blank to use the default.
2. For a private repository, enter a fine-grained token that has access to that repository with **Contents: Read**. The app checks GitHub before creating the account and encrypts the token in SQLite. [GitHub repository contents documentation](https://docs.github.com/en/rest/repos/contents?apiVersion=2022-11-28#get-repository-content)
3. Copy the generated email and password from the client workspace. Share the credentials privately. If the password is lost, use **Client accounts → Reset password** to issue a new one and end the client's active sessions.
4. In the workspace, select **Open file viewer** to browse folders and preview UTF-8 text files up to 256 KB. Only support staff with workspace access can open the viewer. Only an administrator can change the GitHub connection.

GitHub tokens stay on the server. By default Resolve stores the encryption key in `github.key` beside the local database. Preserve this file with a protected backup or configure a stable 32-byte hex key through `RESOLVE_GITHUB_KEY` before connecting private repositories.

## Bootstrap existing workspaces

Make a private bootstrap JSON using the structure below. Give each user a unique password of at least 12 characters. Keep this file outside the app folder, restrict access to it, and remove it from its provisioning location after first startup.

```json
{
  "workspaces": [
    { "name": "Client A", "projects": ["Customer portal"] }
  ],
  "users": [
    {
      "name": "Support lead",
      "email": "support@yourcompany.example",
      "role": "support",
      "admin": true,
      "password": "replace-with-a-unique-password",
      "workspaces": ["Client A"]
    },
    {
      "name": "Client manager",
      "email": "manager@client.example",
      "role": "manager",
      "password": "replace-with-a-different-password",
      "workspace": "Client A"
    }
  ]
}
```

Copy `.env.example` to `.env`, set `RESOLVE_BOOTSTRAP_FILE` to that file, and run `node --env-file-if-exists=.env server.mjs`. This uses a separate SQLite database in `data/`. Bootstrap runs once when the database is empty. A `client` can access their own tickets, a `manager` can access their workspace's tickets, and `support` can access assigned workspaces. An administrator can create client workspaces, manage their connection, and reset client credentials. Running without `--local` also supports first-run admin credentials in `.env` on an empty database.

Ticket details and inboxes poll for updates every four seconds while visible. The app pauses polling while a form field is active.

## Enable EmailJS

Email is recorded in the ticket outbox by default. To send actual emails, configure `RESOLVE_SUPPORT_EMAIL`, `EMAILJS_SERVICE_ID`, `EMAILJS_PUBLIC_KEY`, `EMAILJS_PRIVATE_KEY`, and both template IDs in the server's `.env`. Configure both EmailJS templates to use the `to_email`, `subject`, and `message` parameters. Enable private-key API access in your EmailJS account. Set `RESOLVE_EMAIL_DELIVERY=on` and start the server with `node --env-file-if-exists=.env server.mjs`. Local mode keeps delivery in preview. Attachments remain in the portal. [EmailJS REST send documentation](https://www.emailjs.com/docs/rest-api/send/)

Use **Email** on the support ticket to inspect delivery state. An interrupted send is marked **Needs review** so the provider can be checked before any retry.

## Current scope

The server listens on loopback. External clients need a hosted instance. The original prototype's advanced incident and SLA screens are pending.

Run `node --test test.mjs` to verify the ticket workflow, role and workspace boundaries, attachment access, and persistence.
