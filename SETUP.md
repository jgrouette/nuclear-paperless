# Nuclear Paperless setup

Nuclear Paperless is hosted for free at **https://jgrouette.github.io/nuclear-paperless/**. Everything below is a one-time setup. Your lists and photos never go to GitHub: they stay on your devices and in your own OneDrive.

## 1. Microsoft: sign-in, OneDrive backup, Outlook calendars (about 10 minutes)

Since mid-2024, Microsoft requires new app registrations to live in a "directory". The free way to get one with a personal account is a free Azure account. Azure may ask for a card to verify your identity, but registering an app costs nothing.

1. Go to https://portal.azure.com and sign in with your **personal** Microsoft account. If you're asked to, create a free account.
2. Search for **App registrations**, then click **New registration**.
3. Fill it in:
   - Name: `Nuclear Paperless`
   - Supported account types: **Accounts in any organizational directory and personal Microsoft accounts**
   - Redirect URI: platform **Single-page application (SPA)**, address `https://jgrouette.github.io/nuclear-paperless/`
4. Click **Register**, then copy the **Application (client) ID** and send it to Claude.

Your Stagevision work calendar uses the same app. The first time you click "Connect Stagevision Outlook", Stagevision's Microsoft 365 may say an admin has to approve it. If so, forward that screen to IT. Until they approve it, use Settings › Import calendar file.

## 2. Google: your Gmail calendars (about 10 minutes)

1. Go to https://console.cloud.google.com and create a project named `Nuclear Paperless`.
2. Under **APIs & Services › Library**, enable the **Google Calendar API**.
3. Under **Google Auth Platform**, set it up:
   - App name `Nuclear Paperless`, with your email as support and contact email
   - Audience: **External**
   - Data access: add the scope `.../auth/calendar.readonly`
   - Audience › Test users: add every Gmail address you'll connect
4. Under **Clients**, create a client:
   - Type **Web application**
   - Authorised JavaScript origin: `https://jgrouette.github.io`
   - Authorised redirect URI: `https://jgrouette.github.io/nuclear-paperless/`
5. Copy the **Client ID** and send it to Claude.

Google shows a one-time "Google hasn't verified this app" screen. That's expected for an app only you use, so click Continue. While the app is in Testing, Google asks you to approve it again every 7 days.

## 3. Voice inbox for Siri and Claude (about 10 minutes)

1. Sign up for free at https://dash.cloudflare.com/sign-up. No card is needed.
2. Go to **Storage & Databases › KV** and create a namespace called `nuclear-paperless-inbox`.
3. Go to **Workers & Pages › Create › Worker**, name it `nuclear-paperless-inbox`, and deploy it. Then click **Edit code**, replace everything with the contents of `inbox-worker/worker.js`, and deploy again.
4. In the worker's **Settings**:
   - **Bindings:** add a KV namespace binding with variable name `INBOX`, pointing at `nuclear-paperless-inbox`.
   - **Variables and Secrets:** add a **Secret** named `SECRET_KEY`, set to a long random password. A password generator works well. Keep it private.
5. Your inbox address is `https://nuclear-paperless-inbox.<your-subdomain>.workers.dev/<SECRET_KEY>`.
6. In Nuclear Paperless, go to Settings › Add by voice › Set inbox address and paste that address. Do this on any one device.

### More room: keep the shared copy in D1 (recommended, free)
Cloudflare's free KV allows only 1,000 saves a day, and a busy day of moving things around can use that up. D1 allows 100,000 a day for free. Once it's connected, the worker moves everything across by itself (photos stay in KV).
1. In Cloudflare, go to **Storage & Databases › D1 SQL database › Create**. Name it `nuclear-paperless` and click **Create**.
2. Open **Workers & Pages › nuclear-paperless-inbox › Bindings** (or **Settings › Bindings**) › **Add binding** › **D1 database**. Set the variable name to `DB`, pick `nuclear-paperless`, then click **Add binding** (and **Deploy** if asked).
3. Update the worker code (Edit code › paste the latest `inbox-worker/worker.js` › Deploy).
4. In the app, **Settings** should now say "Shared copy: kept in Cloudflare D1".

### AnyList (meal plan and grocery mirror)
**Only switch this on once AnyList has said it's OK.** AnyList paused the connection on Dec 19 because the first version pulled too often.

In the worker's **Settings › Variables and Secrets**, add these Secrets: `ANYLIST_EMAIL`, `ANYLIST_PASSWORD`, and `ANYLIST_ENABLED` set to `yes`.

How it behaves now: the worker reads AnyList **at most once an hour**, saves that copy, and every device reads the saved copy (devices check at most hourly). If AnyList ever refuses, the worker pauses itself for a day with no retries. To switch it off at any time, delete `ANYLIST_ENABLED`.

Each day's dinners become one Day Plan activity, such as "Dinner: Tacos, Caesar salad". The grocery list appears under Meals › Shopping, and under Lists as "Grocery (AnyList)", read-only.

### Sports team and club calendars
In the app, go to **Settings › Calendars by link**, type a name (for example U16AA) and paste the team's calendar web address, then tap **Add calendar**. Games and practices come into your Day Plans like your other calendars. Tap × to stop one. (Needs the inbox code from update 150 or later.)

### iCloud (and other calendars shared by link)
1. On your iPhone, open **Calendar › Calendars**, tap the **ⓘ** next to the iCloud calendar, turn on **Public Calendar**, and tap **Share Link… › Copy**. (On a Mac: Calendar app, right-click the calendar › Share Calendar › Public Calendar.)
2. In the Cloudflare worker's **Settings › Variables and Secrets**, add a **Secret** named `CALENDAR_LINKS`, set to one line per calendar, for example:
   `iCloud = webcal://p01-caldav.icloud.com/published/2/…`
   For more calendars, put each on its own line.
3. Update the worker code (Edit code › paste the latest `inbox-worker/worker.js` › Deploy).

They load with **Load next week now** alongside your other calendars, and refresh on their own every 3 hours while the app is open (Outlook refreshes every 15 minutes). Anyone who has a share link could view that calendar, so keep the link private; it only lives in your Cloudflare secret.

### Reminders (two dings 2 minutes before each timed Day Plan activity)
1. In Cloudflare, open the worker **nuclear-paperless-inbox** › **Settings** › **Trigger events** (may be called **Triggers**) › **Add** › **Cron Trigger**.
2. Choose **Every minute** (or type `* * * * *`) and click **Add**.
3. On your iPhone, open the app from its Home Screen icon and tap **Turn on** when it offers reminders (or Settings › Reminders › Turn on reminders), then **Allow**.

With the app closed, the iPhone plays its standard notification sound twice (web apps can't use their own sound there). With the app open, it plays the chime chosen in Settings › Reminders.

### Siri shortcut ("Hey Siri, add to Paperless")
In the Shortcuts app on your iPhone, create a new shortcut named **Add to Paperless** with four actions:
1. **Dictate Text**
2. **URL**: your inbox address followed by `/add` (a separate URL action avoids an "unsupported URL" error)
3. **Get Contents of URL** (it uses the URL above)
   - Method: POST
   - Request Body: File, then tap File › Select Variable › Dictated Text
4. **Speak Text**: "Added"

Everything you add with Siri lands in **Not Yet Filed** at the bottom of every day page, for you to drag where it belongs. If you name a list ("must do call the dentist", "add milk to groceries"), the app notes it on the activity. Saying "dash" types " - ", and every word starts with a capital letter. Activities Claude adds go straight to the list you asked for.

**Habits:** say a habit's name to mark it, with "missed" or "yesterday" if you need to: "Water Target", "missed Logged Food", "No Booze yesterday", "Water Target and Logged Food done". It's marked the next time the app is open, for the day you said it. If any other words are in there, it's added as a normal activity instead.

### Apple Watch numbers (test with steps first)
On your iPhone, open Nuclear Paperless › Health › Activity and tap **Copy shortcut address**. Then, in the Shortcuts app, create a shortcut named **Watch numbers** with four actions:
1. **Find Health Samples**: Type is **Steps**, Start Date is in the last **7 days**, Group By **Day**
2. **Text**, with three lines: `NP watch steps`, then the Health Samples variable set to **Start Date**, then the Health Samples variable set to **Value**
3. **URL**: paste the address you copied
4. **Get Contents of URL**: Method POST, Request Body File, File is the Text from action 2

Run it once and allow what it asks for. The numbers show in Health › Activity within a minute, and **What came in last** there shows exactly what was sent. Health data can't be read while the iPhone is locked, so once it works, run it from an automation that starts when you open an app you use every day (Nuclear Paperless itself can't be picked).

### Recipes: save from Safari, copy from AnyList, find photos

These three need the newest `worker.js` in Cloudflare. Everything else about recipes works without it.

**Save from Safari.** On your iPhone, open Nuclear Paperless › Meals › Recipes › **+** › **Save from a website**. Then:

1. Tap **Copy script**.
2. Open Apple's **Shortcuts** app, tap **+**, and name it **Save Recipe**.
3. Tap the **i**, turn on **Show in Share Sheet**, and set what it receives to **Safari web pages** only.
4. Add **Run JavaScript on Web Page**. Delete what's in its box and paste the script.
5. Go back to Nuclear Paperless and tap **Copy address**.
6. Add **Get Contents of URL** and paste the address. Tap its arrow: Method **POST**, Request Body **File**, and for the file pick **JavaScript Result**.
7. Add **Get Dictionary Value** with the key **message**.
8. Add **Show Notification** with the **Dictionary Value** in it, then tap Done.

To use it: on a recipe page, tap Share › **Save Recipe**. Then open Nuclear Paperless. If it says scripts aren't allowed, turn on iPhone Settings › Apps › Shortcuts › Advanced › **Allow Running Scripts**. Apple's wording can differ a little. If you turn on scrambling later, copy the address again and put the new one in step 6.

**Copy from AnyList.** Meals › Recipes › **+** › **Copy my AnyList recipes** › **Start**. The copy comes with the inbox's next hourly visit to AnyList, so look again in about an hour. Nothing in AnyList is changed, and photos aren't copied.

**Find photos (optional).** Off until you add a key. When you tap Search, the words you search for (usually the recipe's name) go to Pexels, an outside photo company. Nothing else is sent. To turn it on, get a free key at https://www.pexels.com/api/ and add it in Cloudflare as a secret named `PEXELS_KEY` (your worker › Settings › Variables and Secrets › Add › type Secret › Deploy).

### Siri reads your lists ("Hey Siri, what's on my list?")
Create a second shortcut named **What's on my list** with three actions:
1. **URL**: your inbox address followed by `/read`
2. **Get Contents of URL** (method GET, the default)
3. **Speak Text**: Contents of URL

Variations: add `?day=tomorrow`, `?list=must` or `?list=groceries` to the address, for example a third shortcut called "What's tomorrow". The app refreshes this private copy whenever it's open and online.

### Scramble your online copies (optional, off until you turn it on)
Needs the D1 database and the inbox code from update 178 or later.
1. On your PC: **Settings › Online privacy › Scramble my online copies**. Save the recovery code in your password manager, type its last 4 characters, and click **Turn on**. If anything goes wrong partway, nothing changes.
2. Link each phone or tablet again: **Link a phone or tablet** on the PC, then **Settings › Scan code** on the phone. Each code works for one device, for 15 minutes.
3. Claude Desktop: install `claude-desktop/nuclear-paperless-scrambled.mcpb` and paste the code from **Copy code for Claude**.
4. Siri: **Copy Siri address** on the iPhone, and paste it over the old address in your shortcut. It already ends in `/add`. The Watch shortcut's address comes from **Health › Activity › Copy shortcut address**. Both can only add things.
5. When everything works, **Remove old readable copies** deletes the old ones and retires the old address. Until then, **Go back to how it was** undoes everything.

Asking Siri to read your lists aloud doesn't work while scrambling is on. If you lose the recovery code and every linked device, nobody can open your lists.

### Claude Desktop (private, recommended)
Run the one-line installer in [claude-desktop/README.md](claude-desktop/README.md). It sets up a connector on your own PC only, so it is never shared with your Claude workspace. Claude can then do anything you can do in the app: add, change, tick off, delete, move and copy activities, manage lists, list sections and projects, and read and mark your habits. After an inbox update, quit and reopen Claude Desktop to get any new abilities.

### Claude and Claude Duet (custom connector)
Only add this to a personal Claude account. In a Team or Enterprise workspace, a custom connector added by an owner can be visible to other members.
In Claude, go to **Customize › Connectors › Add custom connector**:
- Name: Nuclear Paperless
- URL: your inbox address followed by `/mcp` (the bare inbox address works too)
- Authentication: **No sign-in** (the secret key in the address is the protection)

Then you can say "add confirm crew times to my Holiday Show list in Nuclear Paperless" or "what's on my Must Do today?".
