# WhatsApp agent

People forward a client's Urdu voice note or text to your agent's chat, then type `read` in Claude.
Anyone with a paid Claude plan can also have their own Claude start by itself.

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

### 5. Let Claude start by itself (optional, for anyone)

On the website, open **Let Claude start by itself** under **Connect WhatsApp** and follow the steps.
You and every other person do this with your own Claude account, so Claude works only in that
person's projects and uses only their plan. The token is stored encrypted, and can only start that
one task. Changing `WHATSAPP_APP_SECRET` makes the saved tokens unreadable, so people would have to
save them again.
