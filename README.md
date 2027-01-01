# Nuclear Paperless

A personal daily planner and checklist app that works offline and installs on your phone, tablet and computer.

- One page per day: Day Plan, Work, Projects and Personal (Work and Personal each have Must Do, Should Do and Want to Do), with Not Yet Filed underneath. Day Plan is split into AM Coffee, Morning (from 8 AM), Lunch (from 12 PM), Afternoon (from 1 PM) and Evening (from 6 PM); timed entries go in the right part by themselves. Projects and People show the same on every day (they never move); add a project with "+ Add a project" at the bottom of Projects. On the phone, swipe the row of dates to change week. Email button on each day and each list opens your mail app with a tidy copy to send. Each person can have dated meetings (Add meeting, suggested every 2 weeks): build the agenda, Email it to them, then Done moves anything open to the next meeting
- Drag activities within a list or between lists. Timed activities sort themselves into place.
- Press and hold an activity, then let go, to move it to any day this week or next (right-click on a computer)
- Lists page: sections group your lists, and master sections group your sections (like People). Drag lists, sections and master sections up or down to reorder them. Drop a list on a master section's heading and pick the section under it, or drop it right on a section. Select ticks several lists to move them to another section together.
- Sections inside a list: open a list and tap "+ Section" at the top (e.g. January, February in a seasonal list). "+ Activity" beside it adds an activity to the section you pick; activities in no section sit at the bottom. Tap a heading to fold it; drag a heading to reorder sections; its three dots rename or remove it. Drag activities between sections, or use Select, Move to…, List
- Copy and paste a list: Copy this list (three dots inside a list, or Select on the Lists page), then Paste at the top of the Lists page. The new list is separate and keeps the sections, notes, photos and links; the text also goes on the clipboard for other apps
- Reminders: two quick dings 2 minutes before each timed Day Plan activity, even with the app closed (Settings › Reminders)
- Food: log what you eat on the Health page (bottom of the phone, side menu on a computer) or with Log food on any day. Six meals a day, your regulars and saved meals in one tap, 5,690 Canadian basic foods that work offline, store products by name or by scanning the barcode (needs a connection the first time), foods copied from a label, and quick calories. Logged Food ticks itself once breakfast, lunch and dinner are in, or when you tap Finish day; an answer you give yourself always wins
- Targets: the gear on the Health page suggests a calorie and protein range from your weight. It's an estimate to confirm with your doctor or pharmacist, and nothing changes until you save. The Progress tab shows weigh-ins, protein and calories
- Weight goal: set a weekly pace from your first weigh-in, in pounds or kilograms. The Progress tab shows what you've lost since the start, your line against your target, milestones, the targets for the weeks ahead and how each week went. Suggested calories plan for up to 2 lb a week and never go under a floor
- How you felt, on the Health page: one tap on a good day, or nausea, appetite and energy when it isn't. Progress shows which days after a weekly dose are usually hardest and a short summary you can copy for your doctor
- Waist and shirt size: a monthly waist measurement and the shirt size you wear now, with how both have changed
- Appetite support (optional, off until you turn it on in Settings): protein split across meals, water, fibre and strength, tips around a weekly dose day, and a heads-up after two days of eating very little
- Apple Watch: the Activity tab of the Health page shows steps, exercise minutes, strength sessions, sleep and resting heart rate, sent by a shortcut on the iPhone (steps in `SETUP.md`). They also show on each day and in the Sunday review. Calories burned are left out, because the calorie range already counts activity.
- Habits: inside the Health card on each day you tap done or missed for every habit, with that week beside it. The Habits tab of the Health page shows the week and a month calendar, percentage and streak for each habit. Tap + there to add a habit with its own goal (every day, or a number of days a week); the three dots rename, reorder or delete one. Siri and Claude Desktop can mark habits too
- Sunday review: from 6 PM on Sunday a card at the top of Today asks a few questions, one at a time: what you're glad you finished, your health this week (weight, waist and shirt size, calories, protein, how you felt and habits, with what they show beside your calendar; typed notes stay out), what to do with the things that have waited longest, where your booked hours went, the lesson worth keeping, one thing to cancel, and next week's goals. It ends with a one-page summary you can email; health numbers are left out of the email unless you tick a box. Food averages need four fully logged days and weight needs two weeks. Reviews (bottom of the phone, side menu on a computer) keeps every past week. Hours come from your calendars, so they are booked time, not time spent
- Habit coach: plan a big night ahead (drinks, before bed, next day's first meal) and the next day opens as a reset day with a smaller version of each habit. The day after any miss works the same way, and comebacks are counted. Tap once for why you missed. An evening check-in reminder (8 PM, change it in Settings › Reminders) and a monthly check with one change for next month
- Checked-off items drop into a Done section and stay saved
- Every activity can have details underneath: notes, photos and links
- Standing lists such as Groceries, grouped into your own sections
- End of day: unfinished activities move to Not Yet Filed, and timed Day Plan entries tick themselves off when they end
- Move or copy list activities into your days: drag one onto a day (hold Ctrl to copy), or use Select in a list. They land in Not Yet Filed; copies tick off together with the original
- Calendar loading from Outlook and Gmail into Day Plan, automatically: this week and next are always kept up to date (no Friday prompt)
- Every device reads and writes one shared copy on your own Cloudflare inbox; OneDrive keeps a backup
- Import your Paperless lists (Settings › Import from Paperless)
- People columns (set in Settings › People): each person has Connect to Discuss and Follow-up, kept until done. On a PC the day page splits in half, the four day columns on top and a column per person below; on the phone they're a People card. The card also has Other: add any number of people there, each with one simple list of activities. Other stays off the PC's day page; on the PC it's under People: Other in the side menu
- Link a phone or iPad to your PC by scanning a QR code (Settings › Link phone and PC); no signing in on the phone
- Select several activities on a day or in a list and move, copy or delete them together
- Siri and Claude can add activities through a private voice inbox (`inbox-worker/`)
- Claude Desktop can read and change everything in your lists (add, edit, tick off, delete, move and copy activities; create, rename, move and delete lists, list sections and projects) through a private local connector (`claude-desktop/`)

Your data never lives in this repository. See [SETUP.md](SETUP.md) for the one-time setup.

Live app: https://jgrouette.github.io/nuclear-paperless/
- Weekly goals: a This Week strip at the top of every day (Monday to Sunday). Plan any week ahead by going to a day in it. + Step today adds a next step to Must Do. Unfinished goals are kept or dropped in the Sunday review.

Basic food numbers (`food-lib.json`) come from Health Canada's Canadian Nutrient File. Contains information licensed under the [Open Government Licence – Canada](https://open.canada.ca/en/open-government-licence-canada).
Store products come from [Open Food Facts](https://world.openfoodfacts.org) contributors under the [Open Database License](https://opendatacommons.org/licenses/odbl/1-0/). Only the words you search for, or the barcode, are sent, and only when you tap Search or scan. Barcode reading uses zxing-wasm (`LICENSE-zxing.txt`) and happens on your device.
