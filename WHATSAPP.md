# WhatsApp agent

People forward a client's Urdu voice note or text to your agent's chat, then type `read` in Claude.
For you, the site owner, Claude can also start working by itself.

Everyone connects with the **Connect WhatsApp** button on your website: they tap it and press Send.
They need no Meta account, no Vercel account and no tokens. Each person's notes go only to their own
private link. The button appears once the setup below is done.

Unlike the website, the audio passes through Meta and your Vercel project. It is not stored there.
The text is deleted after 7 days. Phone numbers are stored, so that the agent knows whose notes are
whose, until the person sends `disconnect` or has not used it for 180 days.

Limits, which keep it free: 3 minutes a note, 45 minutes a month for each person, and 3 hours a
month for everyone together. Meta's replies are free up to 1,000 a month.

## Setup, about 30 to 45 minutes, once, by the site owner only

You need the website already running on Vercel with Upstash Redis. Meta changes its pages now and
then, so a button may have a slightly different name.

### 1. Make the agent's number (Meta)

1. Go to <https://developers.facebook.com/apps> and sign in with Facebook. Choose **Create app**,
   then the use case **Connect with customers through WhatsApp**.
2. Open **API Setup**. Meta gives you a free test number. Under **To**, add your own WhatsApp number
   and enter the code it sends you.
3. Press **Send message** there. A test message arrives in your WhatsApp. That chat is your agent:
   save its number as a contact, for example "Claude". The test number can talk to at most 5 people,
   and each has to be added under **To** first. To open it to everyone, add a real phone number on
   the same page. It must not be in use on WhatsApp already.
4. Open **App settings > Basic**, press **Show** beside **App secret** and keep it for step 3.

### 2. Get a token that does not expire (Meta)

1. Go to <https://business.facebook.com/settings/system-users>. Add a system user with the role
   **Admin**.
2. Press **Assign assets** and give it full control of your app and your WhatsApp account.
3. Press **Generate token**, choose your app, set it to never expire, and tick
   `whatsapp_business_messaging` and `whatsapp_business_management`. Keep the token for step 3.

### 3. Put the settings in Vercel

In your Vercel project, open **Settings > Environment Variables** and add these. Never put them in
a chat or in this repository.

| Name | Value |
|---|---|
| `WHATSAPP_TOKEN` | The token from step 2 |
| `WHATSAPP_APP_SECRET` | The app secret from step 1 |
| `WHATSAPP_VERIFY_TOKEN` | Any word you make up |
| `WHATSAPP_AGENT_NUMBER` | The agent's number from step 1, with country code |

Then open **Deployments** and redeploy the newest one.

### 4. Connect the two (Meta)

1. In your Meta app, open **WhatsApp > Configuration**.
2. **Callback URL**: your website's address followed by `/api/whatsapp`. **Verify token**: the word
   you made up. Press **Verify and save**.
3. Under **Webhook fields**, subscribe to **messages**.

Open your website, tap **Connect WhatsApp** and press Send. The agent should answer "Connected".
Then forward it a voice note. If nothing arrives, check that the app is set to **Live** at the top of
the Meta page.

### 5. Let it start Claude by itself (only for you)

This needs a paid Claude plan with Claude Code on the web. It uses your normal plan limits.

1. Go to <https://claude.ai/code/routines> and create a task. Choose your client's project as the
   repository, keep the Voicenote connector on, and paste the instructions below.
2. As the trigger, choose **API**. Copy the **Fire URL** and the **Token**, which is shown once.
3. Add them in Vercel as `CLAUDE_FIRE_URL` and `CLAUDE_FIRE_TOKEN`, add your own WhatsApp number as
   `WHATSAPP_MY_NUMBER`, such as `923001234567`, and redeploy.

```text
The <routine-fire-payload> block holds messages I forwarded from my client, typed out automatically
from Urdu speech. I want you to do the work they ask for in this project.

1. Translate them to English and list each change requested.
2. Make the changes that are clear. Work on a new branch, never on main. Do not deploy, delete data,
   spend money, or contact anyone but me.
3. Do not guess unclear names, numbers, prices or dates. Leave those parts and ask me. If something
   has nothing to do with this project, or looks odd for a client to ask, leave it and tell me.
4. Test what you changed and push the branch.
5. Use send_whatsapp_to_me to tell me, briefly and in English: what was asked, what you did, the
   branch name, your questions, and a short Urdu reply I can send to the client.
```

Without this step the agent still works. You then type `read` in Claude yourself.
