# WhatsApp agent

People forward a client's Urdu voice note or text to your agent's chat, then type `read` in Claude.
Anyone with a paid Claude plan can also have their own Claude start by itself.

Everyone connects with the **Connect WhatsApp** button on your website: they tap it and press Send.
They need no Meta account, no Vercel account and no tokens. Each person's notes go only to their own
private link. The button appears once the setup below is done.

Unlike the website, the audio passes through Meta and your Vercel project. It is not stored there.
The text is deleted after 7 days. Phone numbers are stored, so that the agent knows whose notes are
whose, until the person sends `disconnect` or has not used it for 180 days.

## What you can send it

- **Forward** voice notes, texts and pictures from your client. Messages sent within 15 seconds of
  each other are handled together.
- **Type or record** your own instructions. They count as yours, not the client's, so always forward
  client messages and never copy and paste them.
- **Reply** to one of its messages to answer a question or correct it. Claude gets both.
- `hold` collects everything until you send `go`. `help` shows this list, and `disconnect` stops it.

When Claude reports back, it can add a reply for your client with a link that opens WhatsApp with the
text typed in. You choose the chat and press Send.

Limits, which keep it free: 3 minutes a note, 45 minutes a month for each person, and 3 hours a
month for everyone together. Meta's replies are free up to 1,000 a month.

## Setup, once, by the site owner only

You need the website already running on Vercel with Upstash Redis. Nothing else has to be done in
Vercel. Meta changes its pages now and then, so a button may have a slightly different name.

1. **Create the agent.** At <https://developers.facebook.com/apps>, choose **Create app**, then
   **Connect with customers through WhatsApp**. In **API Setup**, add your own WhatsApp number under
   **To** and enter the code it sends you.
2. **Paste two keys.** On your website, open `/setup`, type your owner password, and paste the app
   secret and an access token. The page says where to find them. It finds the agent's number and
   connects Meta to your site by itself.
3. **Try it.** On your website, tap **Connect WhatsApp**, press Send, and forward a voice note.

`/setup` shows whether your token works and whether messages are arriving. If none arrive, set the
app to **Live** at the top of the Meta page. Meta may ask
for a privacy policy address: use your website's address followed by `/privacy`.

The token from **API Setup** stops working within a day. `/setup` explains how to make a lasting one.

Meta's free test number can talk to at most 5 people, and each has to be added under **To** first. To
open the agent to everyone, add a real phone number at Meta that is not in use on WhatsApp already,
then paste your keys on `/setup` again and choose it.

The keys are stored encrypted with a secret that is not in the database. If you replace the Redis
database, paste them again. If you copy this project, set your own owner password in
[`web/lib/owner.js`](web/lib/owner.js) or as `OWNER_PASSWORD_HASH`.

## Let Claude start by itself (optional, for anyone)

On the website, open **Let Claude start by itself** under **Connect WhatsApp** and follow the steps.
You and every other person do this with your own Claude account, so Claude works only in that
person's projects and uses only their plan. The token can only start that one task.

Claude acts on what clients say, so leave only the Voicenote connector on that task, and consider
protecting your `main` branch in GitHub, under **Settings > Rules**.
