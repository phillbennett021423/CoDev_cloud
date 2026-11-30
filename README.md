# CoDev Studio Beta

The app is a single page, `mobile/www/index.html`. It talks to Groq directly from the browser, so there's no backend server to run. The Android app is in `mobile/` (see `mobile/README.md`).

## Use CoDev on the web

CoDev is also a web page you can open on any device: https://phillbennett021423.github.io/codev_cloud/

It's the same page as the apps, published by `.github/workflows/web-pages.yml` whenever `mobile/www` changes on main. Your API keys and chats are saved only in the browser you paste them into, never on the site, and the site never has built-in keys (the workflow refuses to publish if `shared-keys.js` has any). Chat, agents, running Python and JavaScript (`run_code`), Claude's web search, Gemini search, voice, notes and Google apps work there (each visitor signs in with their own Google account, kept only in their browser; see [docs/google-apps.md](docs/google-apps.md#on-the-web-page-github-pages)). Reading whole web pages, the agent browser, sandboxes, Outlier, MEGA, local MCP servers and the 3D/art tools need the Windows app, the Android app or `start-codev.bat`.

One-time setup: **Settings > Pages > Build and deployment > Source: GitHub Actions**, then run **Actions > Web version (GitHub Pages) > Run workflow** (or push a change to `mobile/www`).

## Sharing CoDev with your keys built in

To give someone CoDev with your keys already in it, add your keys as repository secrets (Settings > Secrets and variables > Actions): `CODEV_SHARED_GROQ`, `CODEV_SHARED_OPENROUTER`, `CODEV_SHARED_ANTHROPIC`, `CODEV_SHARED_OPENAI`, `CODEV_SHARED_GEMINI`, `CODEV_SHARED_TAVILY`, `CODEV_SHARED_AZURE_SPEECH` (and `CODEV_SHARED_AZURE_SPEECH_REGION`), `CODEV_SHARED_ODDS`, plus a `PRIVATE_BUILD_PASSWORD` (and optionally `CODEV_FEEDBACK_EMAIL`, where testers' feedback emails go). Any you leave out are simply not built in. Then run **Actions > Private build with built-in keys > Run workflow**, download the zips from the run, open them with 7-Zip using the password, and send the APK or installer to the person directly. These builds are never published as releases, and the public downloads have no keys.

The app uses a built-in key only when its own Settings has none, and Settings never shows it. Someone determined could still dig a key out of the app file, so only share it with people you trust and set a spending limit with each provider.

## Cloud agents (work with your phone and PC off)

The **☁️ Cloud Agents** tab, or **☁️ Run in the Cloud** in the chat's execution modes, sends a task to your agents running on GitHub's servers. GitHub runs it in a full copy of CoDev, with the same agents, settings, tools and headless browser. The reply and any files come back to the chat the task came from the next time CoDev is open. A task can run once or on a schedule (every hour, every day, weekdays or weekly at a time you pick). Nothing needs to be rented: it uses GitHub Actions in this repo, which is free for a public repo.

**Set it up once (about 5 minutes):**

1. **Pick a passphrase** of 12 or more characters. In the repo, open **Settings > Secrets and variables > Actions > New repository secret**, and add it as `CODEV_CLOUD_PASSPHRASE`.
2. **Give the cloud a key.** The cloud uses the same secrets as the private build: `CODEV_SHARED_ANTHROPIC`, `CODEV_SHARED_GROQ`, `CODEV_SHARED_OPENROUTER` and the others (see "Sharing CoDev with your keys built in"). Add at least the one for the provider you use. Your phone's own keys are never sent.
3. **Make a GitHub token** at github.com > Settings > Developer settings > Fine-grained tokens > Generate new token. Choose **Only select repositories** and pick this repo. Under Repository permissions, set **Contents: Read and write** and **Actions: Read and write**.
4. In CoDev, open **⚙️ Settings > ☁️ Cloud agents**. Enter the repo, the token and the same passphrase, then press **💾 Save & test**.

**How it works.** CoDev seals the task with your passphrase (AES-256-GCM) and writes it to the `agent-queue` branch, then starts the **Cloud agents** workflow. The workflow (`.github/workflows/cloud-agent.yml`) opens CoDev in Chromium on the runner (`scripts/cloud-agent.js`). It types the task into a new chat and waits for the agents to finish, then writes the sealed replies, the files they made and the files they wrote in their project folder back to the branch. A check runs every hour for scheduled tasks and only takes a few seconds when nothing is due. The repo is public, so anyone can see the branch, but all they can see is when tasks run and whether they finished. The words and the results stay sealed. The run logs never print them either.

**Limits:**

- **Spending.** Your daily and per-task limits from Settings go with each task. The cloud keeps its own count for the day (`state/spend.json`), separate from the phone's.
- **Time.** One run stops after 2 hours and posts what it has so far. GitHub stops a job at 6 hours, so the runner stops starting new tasks at 5.5 hours and hands the rest to a fresh run.
- **Nobody to ask.** Questions an agent would normally ask you, like spending money or signing in somewhere, get "no" in the cloud. Attachments stay on the device: the cloud gets the message only. The cloud browser has no saved logins.
- **Timing.** A new task usually starts within a minute or two. GitHub can start scheduled runs 5 to 15 minutes late when it's busy, and it pauses schedules in a public repo after 60 days without any commits.
- **No GPU.** These are CPU machines. GPU work (ComfyUI art, LoRA training) still needs a GPU service.

**Remove** a task in the Cloud Agents tab to delete it and its results. A run in progress stops within a minute. Tests: `node --test tests/cloud-agents.test.js` (a stand-in GitHub and a scripted model, so no token or key is needed).

### Run tasks on your own PC (from your phone, free)

Some work needs your computer: Roblox Studio, Godot, Blender, or your real project folder. **🖥️ Run on my PC** in the chat's execution modes (or **🖥️ My PC** in the Cloud Agents tab) sends the task to CoDev on your own PC instead of GitHub's servers. The reply and the files it changed come back to the chat on your phone. It uses the same queue, sealing and results as cloud agents, through a **GitHub self-hosted runner** on your PC. GitHub doesn't charge for self-hosted runners, and there's no server to rent.

**Set it up once on the PC:**

1. Set up cloud agents first (above).
2. In the repo, open **Settings > Actions > Runners > New self-hosted runner**, pick your system, and follow GitHub's steps to download and configure it. When it asks for labels, add `codev-pc`.
3. Start it with `run.cmd` (Windows) or `./run.sh`, signed in as yourself. Don't install it as a service under another account, because it has to reach Roblox Studio and your files. To start it with Windows, put a shortcut to `run.cmd` in the Startup folder.
4. In **Settings > Secrets and variables > Actions > Variables**, add `CODEV_PC_PROJECT_DIR`: the folder the agents should work in, for example `C:\Users\you\Games\MyObby`.
5. For Roblox, leave Studio open on that place with its MCP server turned on. For uploads, set `CODEV_ROBLOX_API_KEY` and `CODEV_ROBLOX_CREATOR` as Windows environment variables.

**How it works.** The **Cloud agents on my PC** workflow (`.github/workflows/cloud-agent-pc.yml`) checks the queue on GitHub's servers in a few seconds. When a PC task is due, it hands the work to your runner. The runner opens CoDev in a hidden browser on your PC with `CODEV_PC_PROJECT_DIR` as the project folder and runs the task as cloud agents do. Your folder is never emptied, and only the files the run changed are sent back, sealed. When the PC is off, the task waits for it (GitHub keeps a waiting job for up to a day).

**Limits and safety:**

- **The PC must be on**, with the runner running (and Studio open for Roblox work). Roblox has no way to run Studio without a screen.
- **Nobody to ask.** Questions are answered "no", as in the cloud, so steps that always ask (such as `roblox_upload`) don't happen on their own. Ask for those in a normal chat on the PC.
- **Keep the runner private.** A self-hosted runner runs workflow code from this repo on your PC. The PC workflow only runs when started by you or by its schedule. Keep **Settings > Actions > General > Require approval for all external contributors** on, and never add pull request triggers to a workflow that uses the `codev-pc` runner. For the most safety, run the queue from a private copy of the repo.

## Windows desktop app

Download and run the installer: https://github.com/phillbennett021423/CoDev_cloud/releases/latest/download/CoDev-Studio-Setup.exe
It adds CoDev Studio to the Start menu and the desktop. Web search works in it without the Python helper. Windows may warn that the app is from an unknown publisher because it isn't code-signed; choose **More info → Run anyway**.

The app's code is in `desktop/` (Electron). To run it from source: `cd desktop && npm install && npm start`.

## Run it in a browser on your computer

**Windows:** double-click `start-codev.bat`. It opens http://localhost:3000 and, if Python is installed, starts the free search helper too.

**Any system:** `npm start`, then open http://localhost:3000. For web search on desktop, also run `python tools/ddgs-helper/ddgs_helper.py` (see `tools/ddgs-helper/README.md`).

`server.js` serves the page on your own computer. It needs Node.js; `npm install` (which `start-codev.bat` runs for you) adds the MCP SDK so the page can use MCP servers on this computer.

## Setup and agent services

`npm run setup` (which `start-codev.bat` runs every time; it skips what's already done) gets a computer ready:

1. checks Node.js and installs the npm packages,
2. creates `.env` from `.env.example` if there is none and checks the keys in it (it only says whether each is set and well-formed, never the value),
3. checks that the Docker engine is running, for agent sandboxes,
4. downloads Chromium for the browser tools (`npx playwright install chromium`, using the Playwright version in `node_modules`),
5. creates the `.codev` data folder for sandboxes, staged changes and browser profiles (gitignored).

Missing Docker or keys are only warnings: CoDev runs without them, with those features off. Setup fails only for an old Node.js, a failed `npm install`, a malformed key or a bad `PORT`. `npm run check` reports without installing anything; `npm run setup -- --skip-browsers` skips the Chromium download.

Settings are read by `config.js` from the environment or `.env`:

| Variable | What for |
| --- | --- |
| `ANTHROPIC_API_KEY` | Anthropic relay (`sk-ant-...`) |
| `OPENROUTER_API_KEY` | OpenRouter (`sk-or-...`) |
| `ODDS_API_KEY` | free-tier market odds in the Outlier tab's scrape (the-odds-api.com); agents' line tracking uses the key in Settings instead (see below) |
| `CODEV_WORKSPACE` | the project folder agents work in; `start-codev.bat C:\path\to\project` sets it too |
| `CODEV_DATA_DIR` | where `.codev` goes |
| `CODEV_VAULT_KEY` | passphrase for the browser tools' saved logins |
| `CODEV_GODOT_PATH`, `CODEV_BLENDER_PATH` | the Godot 4 and Blender executables for the game tools, when they aren't found on their own |
| `PORT` | default 3000; `0` picks a free port |

`server.js` loads the agent services through `agent-services.js`: the sandbox containers and diff review (`desktop/sandbox`) and the headless browser (`agents/browser`). A service that isn't installed is skipped. The page reaches their tools at `POST /agent-tools` (MCP JSON-RPC: `initialize`, `tools/list`, `tools/call`), the review gate under `/agent/`, and what's on at `GET /agent/status`. All of these answer CoDev's own page only. Ctrl+C removes the agents' containers and browser profiles.

## Outlier slips

The **📈 Outlier** tab (when CoDev runs on your computer with `npm start` or `start-codev.bat`) reads your signed-in Outlier pages, scores the props and recommends 4-leg power and flex entries (6-leg optional), weighing same-game correlation, with a fractional-Kelly stake for each and closing line value tracked for the entries you play:

1. **Sign in to Outlier** opens a browser window. Sign in there once and close it. That sign-in is kept in a browser profile used only by this pipeline, in your app-data folder (`codev-server/outlier/profile`), never in the repo, so it carries over between runs. **Forget Outlier sign-in** deletes it.
2. **Scrape & analyze** opens the pages listed under **Pages and sign-in** in a hidden browser, reads the prop cards and odds tables into JSON (`agents/outlier/extract.js`), and runs `tools/outlier-analytics/analyze.py` on them (needs Python 3; set `CODEV_PYTHON` if it isn't on the PATH). **Auto** repeats it every few minutes while the tab is open.
3. With a free `ODDS_API_KEY` (the-odds-api.com), ESPN's public scoreboard and any public odds-comparison pages you list, each scrape cross-references every prop against the other books: no-vig fair price (sharp books first), each book's juice, best price (`tools/outlier-analytics/market_data.py`, stored in `market.db`).
4. **I played this** tracks an entry; mark its legs hit/miss when they settle and the filters retune themselves (see `tools/outlier-analytics/README.md`).
5. **Strategy: Consistency (-119)** looks for props near -119 whose players hit 60–75% with a steady 3/4/5-game baseline and a minutes floor, reads matchup, usage, pace and potential-volume stats off the page, and builds 4–6 leg parlay tickets with their combined odds. These are estimates; no filter guarantees a win.
6. On top of either strategy, the analysis also:
   - flags **orphaned lines**, where a soft book is still near -119 after the sharp books (Pinnacle and the like) moved to -130 or past;
   - keeps legs that work against each other off the same ticket;
   - shares a ruled-out starter's usage out to his teammates' props (from the page's injury notes or a list you type in);
   - drops players whose minutes fell 10% or more over the last two games, or who face one of the stingiest defenses.
7. **⏺ Passive capture** collects props while you scroll Outlier yourself in the live view. A MutationObserver in the page notes each prop card as it appears, including cards a long board removes once they scroll away. Every few seconds CoDev parses them into a scratchpad and the latest read, and re-scores at most every 15 seconds. It never scrolls, clicks or moves your view.
8. The **Under value engine** looks at the props the strategy didn't keep from the under side. A prop is tagged an **Under Value Leg** when at least two under signals line up and the under price still leaves a 2-point edge. The signals are a slow game, a lockdown defense, a teammate's usage coming back, and an inflated public over. A prop is routed to the core picks or the under list, never both, and under legs stay off the over tickets.
9. **Board files in your project folder.** Every analysis writes the whole board to `downloads/new folder/outlier_live_board_dump.json`: props, injuries, each leg's metrics and route, tickets and under legs. A board JSON you save into `downloads/new folder` is read in and audited automatically. It can be a list of props, `{ "props": [...] }`, or CoDev's own dump. Agents do the same with the `outlier_import_board` tool. Both paths are set under **Pages and sign-in**, and an empty field turns that one off.
10. **Ask an agent to scan Outlier.** For a prompt like "go to Outlier and build me a ticket", agents use the `outlier_scan_board` tool. It runs the scan in your signed-in Outlier browser (in a background tab if you're using it) and returns the tickets and under legs. The agent never gets that browser or its cookies, and it can only open app.outlier.bet pages. The scan reads the board after every scroll step, including boards that scroll inside a panel and remove rows as they go, and stops at the end of the board (up to 40 steps). Typed on its own, "outlier" or "outlier.com" opens app.outlier.bet.

    For hit rates ("find me legs hitting 60%+ in the last 5, overs or unders"), agents use `outlier_find_hit_rates`. It sets Outlier's own filters (Hit Rate L5 from 60%, Over/Under, the game and stat when you name them) so the board lists only those legs, ranks every one of them, leaves out players with injury news, and builds a 4-leg regular-line ticket (legs priced near -119, one per game). A repeat within 10 minutes reuses the same read. Lists of legs (`outlier_research_list`) also set Outlier's filters now: each player and the game are ticked instead of scrolling the whole board. When Outlier answers "too many requests" (429) and a run is cut short, CoDev doesn't open Outlier again for 10 minutes and answers from what it already read (`cooldownMs` in the Outlier config changes this).

    It also moves around Outlier for you. Ask "NBA props for the 8pm game" (or "the 3 o'clock game", "Lakers tonight", "Points for the Celtics game") and the agent passes the sport, game and stat to the tool. The scan clicks Outlier's sport tab, any stat filter and the game card with that start time or those teams, reads that game's board and builds tickets from that game's props only. Times are your computer's local time, as Outlier shows them. If it can't find the game, it lists the games it saw so the agent can ask you which one. It only clicks tabs, filters and game cards, never a pick or an entry button, and it never enters anything on Outlier, Underdog or Dabble: the ticket comes back as the agent's reply in chat.

The parser doesn't depend on Outlier's markup, but if it misses props, **Save page snapshot** stores the page (HTML and the data it loaded) in the same folder so selectors can be added to `config.json` there. Agents can read the latest entries with the read-only `outlier_slips` tool. Automated reading may be against Outlier's terms; that's your call. The numbers are estimates, not guarantees.

## Story Studio

The **🎭 Story Studio** tab (on the phone, the **Story** tab) is for writing a game's story with your agents. It works for any game: make a project for each one, and each project gets its own **story bible** of characters, factions, abilities, places, timeline events, lore, quests, items, dialogue, scenes and story arcs. The bible is kept on the device, and **⬆ Import** loads one exported from another device.

- **Agents use the bible.** When a request is about a game's story ("write a backstory for my villain", "create a quest for Skyfall"), agents get the `studio_read`, `studio_save`, `studio_remove` and `studio_export` tools plus a short index of the bible. They read what's already canon before writing and save what they make. Other requests don't get these tools, so they cost nothing extra there. **🤖 Ask an agent** in the studio sends a request to the chat for you.
- **🔒 Lock** keeps an entry exactly as it is. Nobody can change or delete it, agents included, until you unlock it. Talking to a character or running a scene never changes the character either way.
- **🗣️ Talk to a character:** chat with a character in their own voice to hear how they sound. "(ooc)" asks them something out of character. **💾 Save as dialogue** keeps the chat.
- **🎬 Scene Builder:** set where the scene happens, who is in it and the goal or conflict. Agents play each character a line (or four) at a time. You can add a director's note, pick who speaks next, step in with your own line, narration or stage direction, redo the last line, undo, rewind to any line, or tap a line to edit it. Each scene saves as you go. A scene stops after 30 agent turns in one sitting until you say to go on. **🎨 Storyboard** draws up to 4 frames per scene with the picture service set in Settings (free Pollinations by default).
- **📦 Export to your game:** writes `story_bible.json`, `game_data.gd` (GDScript constants such as `CHARACTERS`, `DIALOGUE` and `SCENES`, plus `dialogue_lines()` and `scene_beats()`), one JSON file per dialogue in `dialogue/`, one cutscene JSON per scene in `scenes/`, and `story_bible.md`. Every line has an `id` and the `next` line's id, so the game can play it as a cutscene or walk it as a dialogue tree. With a project folder connected, they save straight into it (`game_data/` by default). Otherwise they download, or on Android they go to the share sheet (Drive, Files, email).

- **🧭 World tools:** join the bible to free tools you may already write in. Everything stays on your device.
  - **Chronicler:** save the bible as a [Chronicler](https://chronicler.pro) vault (Chronicler is a free, offline worldbuilding wiki). Each character, faction, place and event gets a page: its short facts sit in the page's infobox, longer ones are sections, and relationships are `[[links]]`. Open the folder as a vault in Chronicler, edit it there, and import it back. Pages you write yourself come in too: the folder (Characters, Factions, Places…), the page's `subtitle` or a tag says what each page is, infobox properties and `## headings` become fields, and links under `## Relationships` (like `- Enemy: [[Null]]`) join the web. Chronicler's `{{insert: …}}` blocks and `||spoilers||` are read as plain text. Saved into `lore/`, the desktop art tools read it as well.
  - **Azgaar's Fantasy Map Generator:** make a map at [azgaar.github.io/Fantasy-Map-Generator](https://azgaar.github.io/Fantasy-Map-Generator/), then Menu › Export › Export to JSON › Full, and import that file. Each state becomes a faction (territory, provinces, borders, wars, and its ally, enemy, rival and vassal ties), provinces and cities become places with their map positions, cultures and religions become lore, and the roads and sea routes between cities become a routes entry. Every capital comes in, plus the largest cities up to the number you pick (60 by default).
  - **StoryCraftr:** writes the bible into a [StoryCraftr](https://github.com/raestrada/storycraftr) book folder (`worldbuilding/geography.md`, `history.md`, `culture.md`, `magic_system.md`, `technology.md`, `outline/character_summary.md`, `plot_points.md`). StoryCraftr reads every Markdown file in the folder, so its outline, worldbuilding and chat commands stay on canon, with your own OpenRouter key or a local Ollama model. What it writes imports back as lore.
  - Importing adds new names and gives existing entries the imported fields; everything else on them stays, and locked entries aren't touched. Agents can do all of it with `studio_import` ("import my Chronicler vault from lore", "import the Azgaar map maps/continuum.json") and `studio_export` format `chronicler` or `storycraftr`.
  - **Agents and Azgaar maps.** In any chat about maps or worlds, agents also get `map_read` and `map_generate`. `map_read` answers from a map's full JSON export in the project folder: an overview, one state (capital, people, borders, allies, enemies, wars, provinces), city, province, culture or religion, the largest cities by state, markers, and the distance and towns between two cities over the map's roads and sea routes ("how far is Tessel from Hollow Gate by road?"). `map_generate` makes a new map with Azgaar's Fantasy Map Generator from a seed (a number or a word; the same seed always makes the same map), runs the generator in a hidden Chromium on your computer, saves the export to `maps/` and describes it, after asking you. It works in the Windows app and with `start-codev.bat`/`npm start` (it needs internet; `CODEV_AZGAAR_URL` points it at your own copy of the generator). On the phone, make the map on the website and put the export in the project folder.

Every one of these is optional; use only what helps:

- **🎭 Mood faces:** up to seven portraits per character (calm, happy, angry, sad, scared, determined, surprised). Each is drawn to match the calm face, using the character's own seed on the free service, or the calm face as a reference on a paid one. Chats and scenes show the face that fits each line's mood.
- **🔊 Voices and read-aloud:** each character, and a narrator under Project details, gets one of the device's voices with a speed and pitch. With your own ElevenLabs key they can use an ElevenLabs voice instead. That's paid per character, so CoDev stops at 10,000 characters a day. 🔊 says any line, **Speak replies** speaks a chat, and **▶ Play scene** reads a scene like an audio drama.
- **🕸️ Relationships:** link any entry to others (ally, enemy, rival, family, love, mentor, member of) and see the web. Tap a name to see only its relationships.
- **⏳ Timeline:** your world's events in story order. **📈 Story arcs:** a board of arcs and their beats, each marked idea, written or in the game, and optionally tied to a scene.
- **🎤 Interview mode:** questions that dig into a character. You can keep the answers as a lore note.
- **🌿 What if…:** branch a scene from any line into a copy, and the original stays as it is.
- **🔍 Lore checker:** compares an entry, a scene or the whole bible with the rest and lists contradictions. It only reports.
- **🌱 Growth and 📸 snapshots:** characters never change on their own. Growth suggestions are off until you turn them on for a character. **🌱 Suggest growth** after a scene or chat then proposes changes, and each one waits for your **Approve**, with a snapshot saved first. You can save snapshots yourself and go back to any of them.
- **🖨️ Character sheets:** a printable page per character, with portrait, card, relationships and moods. On a phone it goes to the share sheet.

Talking to characters, scenes, lore checks and growth suggestions use the provider picked in Settings through the same call as the chat, so the spending limits apply to them too. Agents' `studio_save` only changes story content, never pictures, voices, locks, growth settings or snapshots.

## Insurance Desk (health and life insurance)

The **🩺 Insurance** tab (on the phone, the **Clients** tab) is a book of business for a licensed health and life insurance agent. Everything is kept on the device: client records in the browser's storage, documents in IndexedDB. Nothing goes to a server unless you export it.

1. **Clients**, laid out like a CRM (Salesforce Lightning style). The list has saved list views (All, Leads and prospects, Clients, Turning 65 in the next year, Medicare, ACA and health, Life and annuity, Follow-ups due, Recently changed), a sortable table with each client's birth date, phone, email, city, ZIP, coverage, premium and next date, and a **Kanban** board by stage: drag a card to another stage, or pick it from the card's menu on a phone. A client's record page has a highlights panel, a stage path (Lead › Prospect › Client › Inactive, click to move), **Details** (opens first, every field in sections, including coverage) and **Related** (policies, household, SOAs, documents, quotes) tabs, and an activity panel to log a call, add a note or set a follow-up, with what's coming up and a timeline of everything that happened. Each client holds households (members, birth dates, tobacco), contact details, ZIP and county, expected income for ACA subsidies, Medicare Part A/B dates, doctors, prescriptions and pharmacy. Each client has policies (ACA, Medicare Advantage, MAPD, Medicare Supplement, PDP, group, ICHRA, dental/vision/hearing, hospital indemnity, term, whole, final expense, IUL, annuities) with carrier, policy and member numbers, effective, renewal and end dates, premium, face amount and the commission schedule. Notes and call summaries, documents (signed applications, drug lists, call recordings) and saved quotes sit on the client too, with an activity log of every change. Clients import from and export to CSV.
2. **Alerts.** Turning 65 (the Initial Enrollment Period, 3 months either side of the birthday month, shown from 90 days before it opens), Medigap open enrollment after Part B starts, AEP reviews (October 15 to December 7) for MA and PDP clients, the MA open enrollment (January 1 to March 31), ACA open enrollment (November 1 to January 15), renewals and anniversaries, policies still pending after their start date, term-life conversion deadlines, expiring SOAs and your own follow-ups. **📅 Add to calendar** saves them as an .ics file for Google or Outlook.
3. **Scope of Appointment.** The CMS product list, appointment date and type, who started the contact, and a signature: drawn on the device, typed, or verbal consent on a recorded call. A signed SOA can't be edited (a correction is a new SOA), keeps a SHA-256 fingerprint so a changed copy shows as altered, and is checked against the 48-hour rule and its exceptions (walk-ins, the last 4 days of an enrollment period) and the 12-month expiry. **🖨 Print / save** gives a page for the file.
4. **Commissions.** Import each carrier's statement as CSV. CoDev finds the policy number, name, amount and period columns (you can change them), matches each payment to a policy by number, or by name and carrier, and compares it with what the policy should pay that month (per member per month, flat monthly, percent of premium, or yearly, with a separate renewal rate). It flags missing and short payments, chargebacks and payments that match no policy, totals what you're owed, and exports the issues as CSV.
5. **Quoting.** A quote brief from the client's file (ages, ZIP and county, income, doctors, drugs, pharmacy, current plan) to paste into a quoting site, and **🤖 Quote with an agent**, which has an agent open the site in CoDev's browser (sign in through the live view), enter the household, compare 3 to 5 plans and save the comparison to the client. It never starts or submits an application or signs anything. Medicare's Plan Finder and HealthCare.gov are listed by default; add your own Sunfire, HealthSherpa, Quotit and carrier links. CoDev doesn't include those engines, carrier contracts or leads: they come with your own licenses and accounts.
6. **🔒 Privacy & backup.** A passphrase encrypts the whole desk and its documents (AES-256-GCM, key from PBKDF2), and the desk locks itself after 15 minutes idle. A forgotten passphrase can't be recovered. **Export backup** writes one file with everything (encrypted when a passphrase is set) that **Restore backup** opens on another device. Agents can't see client files until you turn on **Let agents use client files**, because the details they read go to your AI provider. With it on they get the `insurance_*` tools for insurance requests only, and can look clients up, add or update them (not commission rates), add notes, read alerts, quote and check commissions, but not delete anything or sign SOAs.

The dates follow CMS and HealthCare.gov rules as of 2026. They're reminders, not compliance advice: your FMO and carriers have the final word. Tests: `node --test tests/insurance-desk.test.js`.

## Line tracking with The Odds API

Agents can compare every sportsbook's lines and player props, follow how they move, and get a short list of what to look up on Outlier. It works on the phone, the Windows app and the browser page alike.

**Set it up (about 2 minutes):**

1. Go to [the-odds-api.com](https://the-odds-api.com/#get-access) and sign up for the free plan. You only need an email address; they email you a key.
2. In CoDev, open **Settings > 🎯 Odds API (line tracking)** and paste the key. That's it.

**What agents can do with it:**

- `odds_lookup_list`: the players, props and lines worth checking on Outlier for a game: props whose line or odds moved, props where the books disagree, and props the juice leans on, each with the reason and every book's price. It ends with the legs ready for `outlier_research_list`, so an agent asked for a ticket goes straight to those players on Outlier.
- `odds_player_props` and `odds_game_lines`: one game's props, or a sport's moneylines, spreads and totals, side by side at every book, with the best price for each side and the fair chance with the book's margin taken out.
- `odds_line_movement`: how a line moved, snapshot by snapshot, book by book.
- `odds_steam`: steam and sharp moves in the saved lines: several books moving the same way between two snapshots (steam when it's within 90 minutes), whether a sharp book like Pinnacle moved first, and sharp moves the other books haven't followed yet (a stale price to grab).
- `odds_show_chart`, or **📉 View tracked lines** in Settings: a chart of a line at each book over time and a table comparing the books.

**Credits.** The free plan has 500 credits a month. Listing games is free; a sport's game lines cost about 3 credits; a game's props cost 1 credit per stat (3 for the default stats). CoDev keeps them safe on its own: it saves every answer and reuses it (lines for 30 minutes, props for an hour), spreads the month's credits over its days, always keeps 25 back, and stops before going over. Settings shows how many are left. Each extra group of sportsbooks you tick (DFS apps, Pinnacle in Europe...) multiplies a call's cost. With **Re-check** on, CoDev takes a new snapshot of the lines agents looked at every few hours while it's open, using at most half of the day's credits, so movement builds up by itself.

Without a key, or once the day's credits are used, agents read the odds on Outlier in the browser as before. The numbers are what the sportsbooks show, not picks.

## CoDev's own prop model (free)

The odds tools are the market side; this is the research side, so a prop can be checked with no Outlier visit. It needs nothing to set up: game logs come from ESPN's free public stats, and the market side uses whatever lines the odds tools saved.

- `sports_schedule`: a league's games on a day from ESPN's free schedule (no key): start times on the device and in ET/CT/MT/PT, records, spread and total, live scores. Filter by team or start time ("6:30pm CT").
- `sports_injuries`: ESPN's injury report for the teams asked, or for every team in the games at a start time, Out first.
- `props_hit_rates`: L5, L10 and L20 hit rates at the line, season average and last 5 values for up to 30 legs in one call (Higher/Lower or Over/Under); with a game and no legs it ranks the props the odds tools saved for it.
- `stats_player_log`: a player's game log, pulled automatically (NBA, WNBA, NCAAB, NFL, NCAAF, MLB, NHL): hit rate at the line over L5, L10, L20 and the whole log, average, median, the last 10 games, minutes trend, home/away and vs the opponent. Early in a season last season's games are added.
- `model_prop_edge`: up to 8 legs at once. Each gets the game-log chance (a recency-weighted hit rate blended with a distribution fitted to the log), the market's no-vig chance at your line, a blend of the two (60% market to start), the edge and EV at your price or against a pick'em breakeven, a Kelly stake for priced bets, and a **market check**: the market agrees; money is moving against you; or a **possible trap**, when sharp money is on the other side or the log likes the leg far more than the books do (usually news the log can't see, like an injury or a role change).
- `model_backtest`: every prop line CoDev saved is archived at its close when the game starts, settled from ESPN after the game, and the model is re-run on it with only the games before it. It reports bets, record and ROI at closing prices for a rule (minimum edge, L10 floor, side, stat), calibration, how the market alone, the game log alone and the blend compare, the best market weight (saved only when you ask and there are 100+ settled props), and your own picks' record and closing line value.

**What free data can't match.** ESPN's stats JSON is unofficial and can change shape. The free Odds API plan gives snapshots every 30 minutes or more, not a live feed, so steam is seen after it happens rather than as it happens. US regions don't include Pinnacle; add the Europe region (more credits per call) to see which book moved first. There's no free source of public betting splits or ticket counts. The backtest starts empty and grows with every slate you track; trust it after a few hundred settled props. Tests: `node --test tests/prop-model.test.js`.

## Agents start blank

Every agent, the three built in (Architect, Swarm, Self-Healing) and any you add, starts with empty memory, no shared-memory links and generic instructions: it takes its domain (code, data, research, betting analytics…) from your task, not from a project built into CoDev. New agents get the **General** role, which adapts to any task; the developer roles below are for work on a connected project. Engine-specific rules (Godot) are only added when the task is about that engine. When you switch to an unrelated task, **🧹 New task (clear context)** in the menu empties every agent's memory and shared-memory links, opens an empty chat and can unload the project files, so nothing from the old task carries over; **Clear** next to an agent's memory empties just that one.

## Reading screenshots (Dabble slips and more)

You never upload anything: tell CoDev where the folder is, like you would Gemini. Either name its full path in the chat ("look in G:\My Drive\continuumUniverse\New folder and research the props"; the Windows app and CoDev opened from start-codev.bat can read any folder by path, images only), or click **📸** next to the chat box and pick it (on a phone, pick the screenshots themselves). CoDev remembers the folder, so after that "read my screenshots" is enough. Then ask in plain words: "look at my screenshots and research these props", or "read the newest 3 screenshots". The agent's `read_screenshots` tool sends the images, newest first, to the vision model, which writes down every leg on a slip (player, stat, line, Over/Under, sport, game) or the text of any other image. Prop legs go straight on to `outlier_research_list`, the same research a typed list gets. It reads every screenshot in the folder (up to 100), counts a leg that shows up on several screenshots once, and remembers what it already read, so when you swap screenshots in and out only the new ones go to the vision model. CoDev remembers the folder after a restart; the first time you ask after one, the browser asks you to allow it again. A MEGAsync folder (like `C:\Users\me\MEGA\Screenshots`) or a Google Drive for Desktop folder (like `G:\My Drive\...`) works, online-only files included: they download as they're read, and a slow one is tried again. A folder inside your project works too ("read the screenshots in the Dabble folder"), and so do screenshots attached with 📎 (up to 50 in one message): the vision model reads them 3 at a time first, so the agent can still use its tools and gets each leg once.

## Big files, video, audio and pictures

Attach with **📎**. Nothing to set up for documents: a long PDF (hundreds of pages), a spreadsheet (CSV, TSV, XLSX with every sheet) or a text file is read in full on your device. A short one goes to the agent whole; a long one goes as its start plus a summary, and the agent reads the rest as it needs it with `read_attachment` (pages like "40-45", or every passage that mentions something) and does exact math over every row with `query_table` (filters, sums, averages, medians, totals per team or player), so a big file costs only what the agent reads. The files stay readable for the rest of that chat, even after a restart.

Videos on the web need no key at all. Ask an agent to watch one ("watch this YouTube video and tell me how he paints the helmet"): it opens the video in its browser and `browser_watch_video` captures frames spread across it (or the moments it asks for) and reads its captions or YouTube transcript with times. Claude looks at the frames itself, so it gets what is shown and what is said; then it looks closer at the part that matters with a second call. A video with no captions is listened to: its sound is recorded in the agent's browser as it plays (in real time, up to 5 minutes a call; `listen` and `max_listen_seconds` change that) and Groq's free Whisper writes out the speech with times, so it needs only the free Groq key. Music and sound effects aren't described. It works in the Windows app, `start-codev.bat` and the Android app.

Agents see the pictures their tools return: browser screenshots, video frames, 3D renders and comparison sheets go to Claude with the tool's result (with Groq or OpenRouter, the vision model describes them in words when there's a Groq key). For game art, `art_compare_reference` puts each of your reference pictures beside the agent's render from the same angle and compares them in a grid for outline, colours and fine detail (trims, panel lines, patterns), boxes the worst places and shows them close up. The agent lists every detail that differs, fixes it and compares again. `art_skin_pipeline` does this on every pass when the brief has `references` (with `reference_views` for the angle each one shows), and holds a pass back until it matches `skin_quality.reference_match` (80% to start) in `codev-studio.json`.

One free key adds the rest: get a Gemini API key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) and paste it in **⚙️ Settings > 🖼️ Images, video & big files**. With it, Gemini watches whole videos with their sound (not just frames), transcribes audio files, and reads every page of scanned PDFs. Without it, videos still give up to 12 frames, and with the free Groq key their sound (and audio files up to 25 MB) is transcribed by Whisper.

Ask for a picture ("make a logo for my team", "draw this as a cartoon") and the agent's `generate_image` tool makes it with Pollinations (Flux), which is free and needs no key; without a key it allows about one picture every 15 to 45 seconds, and CoDev waits once and retries when it says to slow down. Gemini (Nano Banana) and OpenRouter can be picked in Settings instead, and are needed to edit an attached picture, but both cost money: Gemini's free tier has no image models, so a free Gemini key covers video, audio and scanned PDFs, not pictures. Pictures show under the reply; tap one to see it full size and download it. To keep usage down, one task makes at most 4 pictures and a day at most the limit in Settings (20 to start), and the Settings section shows today's count.

## Video and audio editing (free, on your computer)

Attach a video (or a song, a voice recording, a logo) with **📎** and ask in plain words: "remove the background noise, keep the people talking and add this song quietly underneath", "make it vertical for TikTok with captions", "cut out the part where I say welcome", "make a GIF of the first 3 seconds". The new file shows under the reply with a player and a **⬇ Download** button. The original is never changed.

Agents edit with four free, open-source tools that run in Docker on your computer, so nothing is uploaded anywhere and nothing costs money:

| Tool | What it does here |
| --- | --- |
| FFmpeg | trim, cut, join, speed, vertical/square reframing, background music (dipping while people talk), voiceovers, text, logos, fades, GIFs, MP3s, compressing |
| Whisper (faster-whisper) | captions burned in or as an .srt file, transcripts, finding when something is said |
| Demucs | keeping only the voices, removing the voices (karaoke), splitting a song into stems |
| DeepFilterNet | removing background noise (wind, hum, crowd, traffic) from speech |
| More free extras | cutting pauses and "um"s, finding highlights in long videos, montages cut to the beat (librosa), speed ramps, smooth slow motion, transitions, animated text, word-by-word captions, color looks, AI voiceovers (Kokoro and Piper), background removal (RobustVideoMatting, rembg) and upscaling (Real-ESRGAN) |

Agents can also use music that's already on your computer: ask for "my lofi playlist" or a song by name and they look in your Music, Videos, Downloads and Desktop folders (or a folder you name) and copy the one they pick into the media folder.

It needs Docker Desktop and works in the Windows app and in CoDev opened with `start-codev.bat` or `npm start`. The tools download once (about 4 GB) the first time an agent edits a video, from **Settings > 🎬 Video & audio editing**, or with `npm run setup -- --media`. If the download fails, CoDev builds them on your computer from `desktop/media/image` instead (10 to 20 minutes). Each edit runs in its own container with no network, and one runs at a time. Long clips take a few minutes: Whisper and Demucs take about as long as the clip on a typical PC. Files live in the data folder under `media/` (`uploads/` and `outputs/`). `CODEV_MEDIA_MEMORY` (default 6g) and `CODEV_MEDIA_CPUS` set the container's limits.

The same service can run on a server for phones and other people's accounts: the host passes `resolveUser` (a folder per account) and `authorize` (the plan check and monthly minutes) to `createMedia` in `desktop/media/index.js`.

## Google apps (YouTube, Maps, Gmail)

Agents can search YouTube, find places and directions, and read Gmail. YouTube and
Maps work with no setup through free basic versions (web search and OpenStreetMap).
A Google API key gives full YouTube and Google Maps results, and signing in with
Google adds Gmail. Sending email is off unless you turn it on, and CoDev asks before
each one. The one-time Google Cloud setup is in [docs/google-apps.md](docs/google-apps.md);
then use **Settings > Google apps**.

## MEGA cloud (replaces Google Drive)

Agents can search and read the files in your MEGA cloud drive and, if you turn it
on, save new files there (`mega_status`, `mega_search`, `mega_read_file`,
`mega_save_file`). Sign in with your free MEGA account under **Settings > MEGA
cloud**, on the computer or the phone; there's nothing to set up in a developer
console. CoDev uses the free, open-source megajs SDK, keeps MEGA's session but
never your password, asks before every save, and never changes or deletes existing
files. With MEGAsync installed, its synced folder (`C:\Users\<you>\MEGA`) also works
as a screenshots folder. Details in [docs/mega-cloud.md](docs/mega-cloud.md).

## CoDev Notes: notes and tables (replace Google Docs and Sheets)

Write notes and data tables in CoDev itself, in the **📝 Notes** tab, in place of
Google Docs and Sheets. Notes are Markdown, with `[[links]]` to other notes (click one
to open it, or to make it if it isn't there yet), `#tags` and a "Linked from" list;
tables are CSV, TSV or JSON files shown as a grid. Agents use the same notes. `notes_search` finds notes by text or `#tag`, `notes_read`
reads one with its `[[links]]` and backlinks, and `notes_write` creates a note, adds
to it (at the end or under a heading), changes one piece of text or rewrites it.
`table_read` does exact math over every row (filters, sums, averages, group totals),
and `table_write` creates a table, adds, changes or deletes rows, or adds a column,
keeping CSV as CSV and JSON as JSON. `notes_status` says where the notes are. They
stay in CoDev on your device with nothing to set up; to have the same notes on your
computer and phone, keep them in a MEGA folder instead (or in the connected project
folder), in **Settings > Notes & tables**. Agent editing is off until you turn it on
there, and CoDev asks before every change an agent makes. Story lore (characters,
factions, places) goes in a Chronicler vault instead: see Story Studio's 🧭 World tools. Details in [docs/notes-and-tables.md](docs/notes-and-tables.md).

## Any profession, any level: teach me or do it for me

CoDev's agents work like a seasoned pro in whatever field you're in, at your level.

- **Your field and level.** Set them in ⚙️ Settings > 🎓 Your field & level, or just tell an agent ("I'm a new real estate agent", "I've been an electrician for 20 years"). CoDev has built-in playbooks for 32 professions and trades (coding, game dev, data, writing, content creation, marketing, sales, small business, bookkeeping, insurance, real estate, teaching, design, art, video, photography, music, the skilled trades, mechanics, healthcare, fitness, food, legal, finance, HR, project management and more): the field's real work, its quality bar, the mistakes beginners make, its key terms, the CoDev tools that fit and a learning path from beginner to pro. Any other field works too: the agent looks up its standards on the web before doing real work.
- **Your level** changes how agents talk: plain words and the why for someone just starting, the non-obvious choices for someone with some experience, peer-to-peer for a pro.
- **Teach me or do it for me.** The button by Send switches how agents help: 🤖 the agent decides (does the work, and explains briefly when you're new), 🎓 teach me (step by step, you do each step and the agent checks your work against the pro standard), ⚡ do it for me (the whole job, finished, with its tools). Saying "show me how" or "just do it" in a message switches it for that message only.
- **Safety first** in licensed or high-stakes fields (electrical, medical, legal, money, insurance): agents give the safety, legal or money check first and say when a licensed pro must do or sign off on the work.

## Using CoDev at work, and handing it to testers

- **💼 Work kit** (by Send): one tap for everyday jobs. Pick one (reply to a client, explain a plan in plain words, compare plans, life-event steps, open enrollment checklist, call notes to a case note, summarize, meeting notes to action items, plan my day...), paste the email or notes into the big box, and the agents do it. The user's field comes first: benefits and health insurance, insurance agent, customer support, then everyday office actions. **➕ Save one of my own** keeps a reusable job in a tap (`mobile/www/agent-ui/work-kit.js`).
- **🔒 Privacy check**: before a message goes to the AI provider, CoDev looks for Social Security numbers, card and bank numbers, tax IDs (EIN), birth dates, Medicare numbers and member or policy IDs, and offers to hide them. It runs on the device and catches the common formats, not everything. Off in Settings > 🔒 Privacy check.
- **👋 Setup guide**: the first time someone opens CoDev, three short steps: what they do (sets their playbook and Work kit), connect the AI (step-by-step for Claude or Groq's free key, skipped when the copy has a key built in) and what to try. Settings > 👋 Easy setup guide opens it again. It never shows in automated browsers (tests, the cloud runner).
- **💬 Feedback** (top bar): rating, what they tried, what worked, what was confusing, how it compares to other AI apps, and whether they'd use it again. It's kept on the device until the tester sends it with the share sheet, email or copy. For a private build, add a `CODEV_FEEDBACK_EMAIL` secret and the Email button fills in your address.
- CoDev can't log into a company's own systems. Testers copy and paste what they need, and only work info their employer allows with AI tools.

Tests: `node --test tests/work-kit.test.js`.

## Memory, web reading and self-checks

- **Memory across chats.** Say "remember that I use Windows 11" (or any fact or preference) and the agent saves it. Saved notes go with every chat, even after **New task**; see, add or delete them in ⚙️ Settings > 🧠 Memory, or turn them off there. Ask "forget that I use Windows 11" to remove one. Keys and passwords are never saved.
- **Earlier chats.** When you mention something from another conversation ("like that bug yesterday"), the agent searches your saved chats for it.
- **Web search and web pages.** `web_search` now also works in a browser tab on the computer running `start-codev.bat` (CoDev's server fetches DuckDuckGo, so the Python helper is optional), and the new `read_webpage` tool reads the full text of a result or any link you give, 8,000 characters at a time. Only public websites are read, never your computer or local network.
- **Self-checks.** Agents compare each action's result with what they expected (right page, player, stat, filters still set) and fix course instead of clicking on blindly. The same tool call never runs a third time in one task, and three failed browser actions stop the tools so the agent explains what went wrong instead of spending more usage.
- **See what it did.** While an agent works, its card shows its plan, each finished step with what it found (⚠️ for problems) and the step running now. Under every reply, **🧭 What CoDev did** lists the steps.
- **Cheaper Claude calls.** Requests to Anthropic use prompt caching, so the instructions and tool list resent on every step of a task are billed at about a tenth of the normal input price.
- **Spending limits.** Settings > 💰 Spending limits sets the most CoDev may spend in a day (default $1) and on one task (default $0.25); 0 turns a limit off. CoDev adds up what each Claude request, paid OpenRouter model and paid picture costs, and shows today's total there. At the daily limit it sends nothing more until tomorrow; at the task limit the agent stops using tools and answers with what it found.
- **Short answers.** Agents lead with the answer and stop: a simple question gets a few sentences. Code, reports, deep research and step-by-step instructions can run longer.

## Every request is sorted first

CoDev is a multi-purpose agent. Before an agent runs, CoDev sorts the request: **code or project files**, **sports props**, **screenshots or images**, or **a general question**. A short follow-up ("now fix it") keeps the type of the message before it. Only code and file tasks get the project's files put in the prompt and the developer rules below; for anything else the Architect and Swarm agents answer like the General agent and leave the project folder alone unless you ask about a file. The Console shows how each request was sorted.

## Autonomous developer workspace

Every code or file task is treated as a task on your project. You don't type file paths or paste code:

- **Workspace auto-injection.** Each agent request carries the project's file tree, the file open in the editor, the files agents just changed and the files that best match the task. The amount is capped per provider (about 14k characters on Groq, whose free tier has small per-minute token limits, 30k on OpenRouter, 80k on Anthropic); agents read anything else with their tools.
- **Autonomous execution.** Agents search the project, edit files and, where a command tool exists, run the code, tests or build themselves. Tools are always on.
- **Locked developer roles.** Each agent has a role (Agent Configuration → Developer Role): **Architect** plans and implements, **Swarm** builds on the team's changes, **Self-Healing** re-reads changed files, runs what can be run and fixes failures. A role's prompt always applies; an agent's own instructions only add to it. In Group Swarm the agents run Architect → Swarm → Self-Healing, each seeing what the others changed. With 🛡️ Self-Healing on, a solo or background task that changed files gets a verify-and-fix pass afterwards.
- **🚀 Coding autopilot** (Settings, on by default). On a coding task the agents code it all the way through without stopping you: no approval cards for commands, file writes or tools, and an agent that ends its turn with a question ("Should I…?", "Want me to…?") is told to make the reasonable choice itself and keep going (up to 3 times per agent). It gets up to 150 tool rounds instead of 40, is told to run the project's tests, build or linter and fix every failure before it finishes (trying a different approach after 3 failed fixes), and every coding task gets a verify-and-fix pass afterwards even with 🛡️ Self-Healing off. Commands that could wreck the machine or the repo are refused outright instead of asked about: wiping `/` or the home folder, `mkfs`/`format`/`diskpart`, shutting down, force-pushing or deleting a remote branch, and piping a download into a shell. Browser sign-ins and anything that spends money or sends something outside CoDev (MEGA writes, email) still ask. Turn it off to get the approval cards back.

**Files with keys stay hidden.** Agents can't list, search, read or write hidden files and folders (`.env`, `.git`, anything whose name starts with a dot), env files like `production.env`, key and certificate files (`.pem`, `.key`, `.pfx`, `.p12`, `.keystore`, `.jks`) or `secrets.*` and `credentials.*`, whichever folder tools they use: the sandbox, the Windows app's, the Python helper's or the page's own. Commands an agent runs directly on your computer (outside the sandbox) aren't filtered, so leave those off if that matters to you.

**Run file edits and commands without asking me first** (Settings) is on by default, so agents save files and run plain test and build commands without asking. Any other command on your real computer still asks first, since a command could open apps or drive the mouse and keyboard. Turn the setting off to approve each change.

When an agent needs your OK, it asks with a card in the bottom corner and waits there. The rest of CoDev keeps working meanwhile: switch chats and agents, scroll back through old messages, open Settings, and answer the card when you're ready. CoDev never pulls its window to the front or takes the keyboard to ask, and an agent's browser that needs you waits for you to open its computer (🖥️) instead of popping it open.

| Where CoDev runs | Project the agents see | Edits | Run code |
| --- | --- | --- | --- |
| Windows app | project folder chosen in Settings | saved to disk | yes |
| Browser via `start-codev.bat C:\path\to\project` | that folder, through the helper (read and search) and the agent sandbox | staged for your diff review; with `CODEV_HELPER_AUTONOMOUS=1` the helper also saves them directly | in the sandbox with Docker; directly with `CODEV_HELPER_AUTONOMOUS=1` |
| Desktop Chrome/Edge via `npm start` | 📁 Connect Local Folder (sub-folders included) | saved to disk | only with the helper |
| Android app | files picked in Project Files | kept in CoDev; Save copies them | no |

## Big codebases and game engines

For code tasks, CoDev builds a map of the project on your device (`mobile/www/agent-ui/code-intel.js`), so agents work file by file instead of guessing from a few files. Nothing is uploaded, and it costs nothing extra to run.

- **Project map.** For each file, the index holds its functions, classes, methods, GDScript signals and `class_name`s, shader uniforms and scene nodes (with line ranges), plus which files it imports or loads. That covers `import`/`require`, `<script src>`, `preload`/`load("res://...")`, `extends`, `.tscn` resources, `#include` and Python modules. It also reads `project.godot` for the Godot version, main scene and autoloads. The request's prompt gets where the names it mentions are defined, and the files that define them rank first.
- **Agents' tools.** `code_map` gives the overview, or zooms into a folder or name. `find_symbol` shows where a name is defined and every use, including signals connected in `.tscn` files. `file_outline` lists a file's symbols, imports and dependents. `read_lines` reads exact line ranges of long files. Agents find every caller before they change a signature, plan multi-file changes first, and check afterwards that nothing still uses the old names. Code tasks get up to 40 tool steps instead of 24, within the spending limits.
- **🏗️ Architecture review.** `architecture_review` lists copy-pasted blocks, the same function or class defined in several files, code nothing mentions, import cycles, files over 800 lines and functions over 100 lines. It never reports engine callbacks (`_ready`, `_physics_process`, shader `fragment`...) or signal handlers connected in scenes. The **Architecture** role (Agent Configuration → Developer Role) starts from this review and refactors in small steps that keep behavior the same.
- **🎮 Game engine work.** Any task about Godot, GDScript, C# in Godot, shaders, 3D math, physics loops, hitboxes or frame data gets a built-in game engine guide. It covers Godot 4 syntax, the shading language, quaternions and coordinate spaces, fixed-step physics, and how to build frame-data state machines. `godot_check` checks scripts, scenes and shaders without running Godot. It flags Godot 3 code in a Godot 4 project, mixed indentation, physics in `_process`, movement that depends on the frame rate, shaders written as raw GLSL or with integer literals, C# classes missing `partial` or `override`, `Velocity.Y = 0` (CS1612), and `res://` files that don't exist. When a command tool is on and Godot is installed, agents also run `godot --headless --check-only --script ...` and load the main scene headless to catch real parse and runtime errors. The **Game Engine** role is the specialist for this work. The Self-Healing pass runs `godot_check` on the Godot files that changed.

`node --test tests/code-intel.test.js` tests the map, the tools, the review and the checks.

### The project's brain: decisions, templates, run log and data pulls

CoDev keeps what it learns about a project as plain files in a visible `codev/` folder inside the project (`mobile/www/agent-ui/project-brain.js`), so it lasts across sessions, travels with the project (flash drive, git, another computer) and you can read and edit all of it. With no writable project folder, the same files are kept in CoDev on this device, per project.

- **`codev/decisions.md`: architecture decisions.** Agents record a decision with `record_decision` when a design is settled (a data structure, a pattern, a folder layout): what, why and which files. Every later coding task gets the newest decisions and the ones that match the task in its prompt, and `project_decisions` searches the rest. A new decision can supersede an old one, which then drops out of prompts.
- **`codev/snippets/`: your templates.** Put your own boilerplate, architecture templates and shader structures here, one file each, with an optional first comment line `tags: player, movement` (and `when: ...`). Only templates that fit go in: a template in another language than the task (from the files being edited and the request) is left out, the rest must match the task on a tag or a word of its name, and at most 3 go in within a hard 6,000-character budget (about 1,500 tokens). The others are only named, for `snippet_library get`. The agent's progress shows which templates were loaded and why (📚 Templates: player_controller.gd (tag player, tag jump, gdscript)). `codev/` files never go into the general workspace context, so templates can't crowd out your code.
- **`codev/runlog.md`: what was tried, what failed, what fixed it.** After each coding task the QA pass appends an entry. Later tasks on the same files, or about the same thing, get the failures and their fixes as "lessons from earlier runs"; runs that passed cleanly stay out of prompts.
- **`pull_context`: data without copy-pasting.** Agents save named sources in `codev/sources.json` (a web page or JSON API with an optional `json_path`, one of your pre-approved helper commands, or a project file) and pull them into `codev/context/<name>.md`, where later sessions see them too. Pulled data is marked as data, not instructions.

### Coding loop: plan, build, independent QA, engine checks, rollback

- **One coder that plans first.** The Architect role reads what it needs, writes a short plan (files, data structures and signals, how it will verify), then builds it, following the project's decisions and templates.
- **↩ Checkpoint and one-click rollback.** Before a coding task writes straight to disk, CoDev snapshots the project folder (`checkpoint_create`, in `desktop/gamedev/checkpoints.js`). The snapshots live in a shadow git repository in CoDev's data folder (`CODEV_DATA_DIR` or `~/.codev`), never in your project's own `.git`, so they work on any folder and never touch your branches. The ↩ button by the chat box puts the folder back as it was before the last task (after you confirm); the state before the rollback is saved too, so it can be undone. Agents also get `checkpoint_list` and `checkpoint_restore` (always asks). Needs git (free).
- **Engine checks CoDev runs itself.** After the coder, CoDev runs `godot_check` on every changed Godot file and, when Godot is installed, `godot --headless --check-only` through `godot_validate` (`mobile/www/agent-ui/qa-loop.js`). The model doesn't decide whether to run them.
- **Independent QA agent from a clean context.** The QA / Self-Healing agent gets only the task, the changed files, the commands run, the engine checks' findings and a short summary of what the coder says it did, as claims to verify. It never sees the chat, web results, memory or the coder's reasoning. Its directive: find what's broken and write the smallest patch; no refactors or features. For Godot changes CoDev re-runs the engine checks after each QA round, up to 3 rounds, and says in the chat whether they passed. It runs when 🛡️ Self-Healing is ticked, and on every coding task with 🚀 coding autopilot on.
- **`godot_screenshot`** runs a scene with Godot's Movie Maker for a moment and returns the last frame as a picture, plus any errors printed, so agents can check a visual change (camera, UI, shader, lighting). It opens a game window briefly, since real rendering can't run headless.

Tests: `node --test tests/project-brain.test.js tests/qa-loop.test.js` (template choice and budget, decisions, pulls, the engine gate, the clean QA brief, the run log, and the whole flow in the real page).

### Godot editor and Blender on your computer

In the Windows app and with `npm start`, agents also get tools that work with Godot and Blender installed on the same computer (`desktop/gamedev`). There's nothing to sign up for. Agents send short JSON commands to the editor, while the game's own loop stays in GDScript/C#. Blender and Godot pass models to each other as `.glb` files saved in your project.

- **`gamedev_status`** says what it found: the folder with `project.godot` (the project folder or up to three folders down), Godot, Blender, and whether the editor bridge is connected.
- **`godot_validate`** runs the real Godot headless on the project as saved on disk. It parse-checks each script (`--check-only --script`) and can run the main scene for a few seconds to catch runtime errors. With sandbox review on, it checks the changes once you've approved them.
- **`godot_editor`** controls the editor you have open through the **CoDev Bridge** plugin. It can list the scene tree, open and save scenes, add nodes, place `.tscn` scenes and `.glb` models, set and read properties, select nodes, rescan for new files, and play or stop the game. Changes appear in the editor straight away, and `save_scene` writes them to disk.
- **Undo for everything an agent does.** Each `godot_editor` edit (add, place, set, remove, attach a script, connect a signal) is one step in Godot's own undo history, named "CoDev: ...". Press Ctrl+Z in the editor to take back any of them, like your own changes. Agents can `undo` their own last edit too, but never yours unless you ask.
- **Engine docs from your exact Godot version.** `class_docs` reads Godot's own class database in the editor you have open: a class's properties, methods, signals and enums (and a node's script's), so agents use names that exist in your version instead of remembered ones. `find_class` looks up class names, including your `class_name` scripts.
- **Scripts and signals.** `attach_script` puts a saved `.gd` on a node (it refuses a script made for a different node type) and `connect_signal` wires a signal to a method, saved with the scene.
- **Playtesting.** After `play`, agents can test the running game: `game_input` presses input actions, keys and clicks for as long as asked and reports how watched nodes moved, `game_state` reads the running scene tree and script variables, `game_log` returns the game's errors, warnings and prints (Godot 4.5 and newer; older versions read the log file), and `game_shot` returns a frame. That lets an agent play, check, fix and play again instead of guessing. It goes through a small helper the bridge adds as an autoload (`CoDevPlaytest`), which talks over Godot's own debugger connection and only wakes up when the game is started from the editor, so exported games never run it.
- **`godot_install_bridge`** copies the plugin to `addons/codev_bridge`, turns it on in `project.godot` and adds the playtest helper autoload. Run it again to update an older bridge (`gamedev_status` says when yours is older). CoDev asks you first. Then open or reopen the project in Godot 4. The plugin listens on 127.0.0.1 only (port 6510 to 6519). Each time the editor starts, it writes a new random token to `.codev_bridge.json` in the project, which is added to `.gitignore`, and refuses any command without that token.
- **`blender_run`** runs a bpy script in Blender in the background (`blender --background --python ...`) and saves the result into the project. If the output path ends in `.glb`, the scene is exported for Godot automatically. CoDev asks you before every run, because the script is Python running on your computer. CoDev's own keys are taken out of the environment of Blender and Godot.

### Scene dressing: furnishing rooms from your own assets

Agents can furnish and arrange a 3D scene with the models already in your project, put things where they'd really go, and adapt to what you change. It's all local code in `desktop/gamedev` (`asset-index.js`, `scene-dressing.js`): free, no model or service is called, and the same seed gives the same layout.

- **`scene_assets`** scans every `.glb`/`.gltf` model and `.png`/`.jpg` texture in the project and works out what each one is from the file itself, with no manifest or naming rules: its kind (desk, desk lamp or floor lamp, office chair, rug...), its real size in meters from the geometry (a model exported in centimeters is spotted and scaled), its materials, its colors (embedded PNG textures are averaged) and its style (retro, modern, industrial, wood, chrome, dark, warm...). A plain "lamp" 0.45 m tall is a desk lamp and one 1.6 m tall is a floor lamp. Only changed files are read again. **search** finds "80s desk lamp" or "dark wood table".
- **`scene_dress`** places things by built-in rules: lamps, monitors and mugs stand on the desk's measured top, the office chair is tucked in front of the desk facing it, chairs go around a dining table, nightstands beside the head of the bed, rugs under tables, pictures on the wall above the sofa, plants in corners. Nothing overlaps, everything stays inside the room, and big furniture keeps a walkway clear in front. It picks the assets that match the style asked for and what you've shown you like, and builds on the open scene (a desk already there gets the lamp rather than a second desk). Rooms: `office`, `bedroom`, `living_room`, `dining_room`, `kitchen`, or any list of items. Kinds missing from your library get gray placeholder boxes. In Godot it places everything under a `Dressing` node in the open editor (then `save_scene`); for Blender it writes a bpy script for `blender_run`.
- **Learning from your edits.** Every placement is logged. Before each new dressing (and on **`scene_learn`**), CoDev compares the open scene with the log: a prop you moved teaches where that kind of thing goes on that kind of surface, one you deleted counts against that asset and its look (decor you keep deleting is left out after twice), an asset you swapped in is preferred next time along with its style, and a prop you put on a surface teaches a new "goes on" rule. `scene_learn` also takes feedback in words ("more wood", "I don't like this lamp") and corrections ("this is a nightstand"). It's kept in the project's `.codev/scene/` folder, so committing it shares the taste with a team.
- **`scene_edit`** works the way furniture does: **clear** takes everything off a surface and keeps the surface, **remove** takes a thing away with what's on it, **move** carries what's on it along.

The CoDev Bridge plugin now reports world positions; run `godot_install_bridge` again in a project that has the older one. Shelf levels, wall-mounted lights and Unreal or Maya aren't covered yet. Tests: `node --test tests/scene-dressing.test.js` (it builds its own `.glb` files and uses a stand-in editor).

CoDev looks for Godot and Blender on the PATH, in their usual install folders, and for Godot also in Downloads and Desktop (`Godot_v4...exe`). Set `CODEV_GODOT_PATH` or `CODEV_BLENDER_PATH` in `.env` (or Windows' environment variables) to point at a specific one. Tasks that mention Blender, bpy or glTF also get a short bpy reference with the game engine guide. Tests: `node --test tests/gamedev.test.js` (it uses stand-in Godot and Blender, so neither has to be installed). `node scripts/godot-bridge-e2e.js --godot <Godot executable>` drives the bridge in a real Godot editor (docs, undo, signals, a playtest); the **Godot bridge (real editor)** workflow runs it on Godot 4.3 and 4.5 for every change to `desktop/gamedev`.

### Roblox games

Agents build Roblox games in the place you have open in Roblox Studio, in the Windows app and with `npm start`. CoDev talks to **Roblox Studio's own MCP server**, which is free and built into Studio, so there is no plugin to install. To turn it on, open Studio, then in the Assistant panel choose **…** > **Manage MCP Servers** > **Enable Studio as MCP server**. CoDev starts it the way any MCP client does: `%LOCALAPPDATA%\Roblox\mcp.bat` on Windows and `StudioMCP` inside `RobloxStudio.app` on a Mac. To use another Studio MCP server, such as Roblox's older open-source `rbx-studio-mcp`, set `CODEV_ROBLOX_MCP` to its path and `CODEV_ROBLOX_MCP_ARGS` to its arguments (for example `["--stdio"]`).

The game's code lives as files in your project folder, in the Rojo layout, so you can check it, undo it and keep it in git:

- **`roblox_init_project`** makes `default.project.json` and `src/shared`, `src/server` and `src/client`, with a starter config, leaderstats and a client script. `Name.server.luau` becomes a Script, `Name.client.luau` a LocalScript, `Name.luau` a ModuleScript, and a folder with an `init` script becomes that script.
- **Starter games.** `roblox_init_project` with `template` set to `obby`, `tycoon` or `simulator` makes a whole working game instead of the empty starter:
  - **obby:** stages, checkpoints, kill bricks, a "skip stage" product and a speed pass.
  - **tycoon:** a claim pad, droppers, buy buttons, a 2x cash pass and a cash pack.
  - **simulator:** training, rebirths, and remotes the server checks (cooldowns and costs on the server, nothing trusted from the client).

  Every template saves player data with a session lock, retries and autosave (so data isn't lost or duplicated across servers), checks game passes on the server, and grants developer products only after the save works, so a purchase is never lost or granted twice. Each one passes `roblox_check` and plays without errors.
- **`roblox_check`** compiles every script with the real Luau compiler (luau-web, Luau built for WebAssembly, so nothing extra has to be installed). It then applies CoDev's Roblox rules and catches:
  - remotes that use the client's arguments without checking them
  - DataStore calls outside `pcall`
  - developer products prompted with no `ProcessReceipt` in a server script, so players would pay and get nothing
  - server-only services in LocalScripts, and `LocalPlayer` on the server
  - loops that never yield, `FindFirstChild(...).X` without a nil check, `loadstring`, and the deprecated `wait`/`spawn`/`delay`

  It needs no Studio, and it can check a snippet before the agent writes it.
- **`roblox_diff`** shows what a sync would change before it happens, line by line: which scripts are new, which changed (lines now in Studio marked `-`, lines from the files marked `+`), and a warning on any script someone edited in Studio since CoDev's last sync.
- **`roblox_sync`** puts the scripts into the open place at the paths the project maps them to, sending only scripts that changed. It refuses if anything fails to compile. It also refuses to overwrite code edited inside Studio (or a script that was already in the place) unless told to, so work done in Studio is never lost silently. The whole sync is one ChangeHistoryService recording, so one Ctrl+Z in Studio undoes it, and a sync that fails partway is rolled back. CoDev remembers what it synced in `.codev/roblox-sync.json` (kept out of git).
- **`roblox_playtest`** presses Play, waits, reads the output, takes a picture of the game view and stops. It returns the error lines with their script and line number.
  - With `players` set from 2 to 8, it runs a **multiplayer test** instead: a local server with that many player clients, like Test > Clients and Servers. It returns the output and errors of the server and of each player separately, so bugs that only show up with a second player are caught (a slot two players both claim, a remote that fires to the wrong client, data saved under the wrong key).
  - It works through Studio's `StudioTestService`. CoDev adds two small test scripts to the place for the test and removes them afterwards.
  - Roblox has no headless Studio, so playtests need Studio open on a computer. From a phone, use **🖥️ Run on my PC** (see "Run tasks on your own PC").
- **`roblox_studio`** calls any of Studio's own tools by name (`list` shows them). Agents use it to build the world with `execute_luau`, look around the place, insert Creator Store assets, generate meshes and materials, and capture the screen.
- **Art, sound and animations into Roblox.**
  - **`roblox_export_model`** makes a Roblox-ready copy of any `.glb`, `.gltf`, `.fbx`, `.obj` or `.blend` in Blender. It applies transforms, decimates each mesh under Roblox's limit of 20,000 triangles (or your own budget) and triangulates it. It also keeps at most 4 bone weights per vertex (Roblox's rule), shrinks textures to 1024, and exports `.fbx` (keeping the rig and animations) or `.glb`.
  - **`roblox_asset_check`** reads a `.glb` or `.png` against those limits without Blender.
  - **`roblox_upload`** sends a file to Roblox through **Open Cloud**, Roblox's free public API, using your own key. It handles models (`.fbx`/`.glb`/`.gltf`/`.rbxm`), images (as a Decal, and when Studio is connected it looks up the image id that scripts need), audio, video, and animations as `.rbxm`/`.rbxmx`.
  - Each id goes into `assets/roblox/assets.json` and the generated `src/shared/Assets.luau`, so scripts use `require(ReplicatedStorage.Shared.Assets).Coin`. With `insert`, a model is also placed in the open place and scaled to `height_studs`.
  - CoDev asks before every upload, because it publishes to your Roblox account.
  - To set it up, make a key on the Creator Dashboard (**Open Cloud** > **API Keys**, with the Assets API's Read and Write permissions). Put it in `.env` as `CODEV_ROBLOX_API_KEY`, with `CODEV_ROBLOX_CREATOR=user:<your id>` or `group:<id>`. The key only goes to apis.roblox.com, never to Blender.
  - Open Cloud takes animations only as Roblox's own `.rbxm` files. A Blender animation reaches Roblox through Studio's 3D Importer, which builds the clip from the `.fbx` that `roblox_export_model` writes.
- **`roblox_guide`** is the Roblox studio pack. It covers the workflow, the Luau house style, anti-exploit rules, saving player data, publishing and performance, plus monetization: game passes, developer products and `ProcessReceipt`, subscriptions, private servers, Creator Rewards, ads and DevEx, with fair pricing rules. Requests about Roblox also get a **Roblox game developer** playbook.

Tests: `node --test tests/roblox.test.js`. It uses a stand-in Studio (`tests/fixtures/fake-roblox-studio.js`) that speaks MCP like Studio's own server and runs the Luau it gets in the real Luau VM over a mock DataModel. End to end: `node scripts/roblox-bridge-e2e.js` builds a small coin game with a shop, catches a planted runtime error in a playtest, fixes it and plays it clean. Add `--real` to run the same check against Roblox Studio on your computer, with an empty Baseplate open. `node --test tests/roblox-assets.test.js` covers art and uploads with a stand-in Open Cloud. `node scripts/roblox-assets-e2e.js` makes an 81,000-triangle rigged model in real Blender, fits it to Roblox's limits and uploads and inserts it. `--real` uses your key and Studio.

## Game art pipeline (skins, textures, 3D, marketing)

CoDev covers what an AI creative platform like Layer does for cosmetics and skins, with free, open-source tools that run on your own computer. Agents get the `art_*` tools in the Windows app and with `npm start`/`start-codev.bat`, and Claude Code or Cursor can drive the same tools through `codev-mcp.js`. Ask in plain words ("pitch 4 directions for a mech knight skin", "weather these plates from new to battle-damaged", "rig this armour on our base character") and the agent picks the tools. `art_status` says what is installed and what each missing piece unlocks.

**What it runs on.** Everything is optional. Without any of it, concepts still come from the free Pollinations service, and PBR maps, weathering, reframing, upscaling and sound effects run on Python.

| Tool | Free from | Unlocks |
| --- | --- | --- |
| Python 3 + `pip install numpy pillow rembg` | python.org | PBR maps, weathering, cut-outs, contact sheets, sound effects |
| ComfyUI | github.com/comfyanonymous/ComfyUI or the ComfyUI Desktop app | every checkpoint you install (FLUX, SDXL, your own), LoRAs, inpainting, try-on, sketch-to-image, outpainting. Add ComfyUI_IPAdapter_plus for style references and outfit pictures, and a scribble/lineart ControlNet for sketches |
| kohya sd-scripts / ostris ai-toolkit | GitHub | training style, character and edit LoRAs on your GPU |
| Blender 4 | blender.org | remesh, UVs, PBR baking, rigging, retargeting |
| Real-ESRGAN ncnn, Piper, FFmpeg, Coqui TTS | GitHub / ffmpeg.org / pip | 4x upscaling, offline voice lines, voice filters, consented voice cloning |

Point CoDev at them in `.env` (see `.env.example`): `CODEV_COMFYUI_URL`, `CODEV_COMFYUI_DIR`, `CODEV_KOHYA_DIR`, `CODEV_AITOOLKIT_DIR`, `CODEV_REALESRGAN_PATH`, `CODEV_PIPER_PATH`, `CODEV_PIPER_VOICES`, `CODEV_FFMPEG_PATH`, `CODEV_TTS_PATH`, `CODEV_PYTHON`.

**Layer 1: your studio's look.**
- `art_lora_train` trains a style or character LoRA from your own art (kohya on SDXL/SD 1.5, ai-toolkit on FLUX). It can also train an edit LoRA from before/after pairs (FLUX Kontext or Qwen-Image-Edit), which learns a post-processing pass like your colour grade, edge highlights or weathering.
- "prepare" lays out the dataset and picks the settings from the picture count and your GPU memory. "start" trains in the background. When it's done, the LoRA is copied into ComfyUI and attached to the style.
- `art_captions` reviews the captions: missing ones, missing trigger words, style words that would leak, duplicates, pictures too small. "auto" captions with BLIP.
- `art_style` clones a style on the spot from a few reference pictures. It saves the references and palette under a name that every generation can use.

**Layer 2: concepts.**
- `art_generate` pitches several directions across several models in one call, with your style, LoRA and references applied, and shows a contact sheet.
- `art_edit` inpaints part of a picture (swap a pauldron, recolour a visor) or reworks the whole picture.
- `art_try_on` fits an outfit or armour onto a character's pose inside their silhouette.
- **🖍️ Sketch to image** in the menu is a drawing pad that redraws your sketch in the studio style each time you pause (ComfyUI; a turbo or schnell model keeps it near real time).

**Layer 3: 3D and surfaces.**
- `art_materials` makes up to 40 tileable material concepts at once, each with a full PBR set.
- `art_pbr_maps` turns any texture into albedo, normal, roughness, metallic, AO, height, curvature and a Godot ORM map.
- `art_weathering` ages a texture set from factory-fresh through light, worn and battle-damaged to ruined: chipped edges, scratches, rust in cavities, scorch, grime and dust.
- `art_mesh` works in Blender:
  - "cleanup" repairs raw AI meshes and decimates them to your triangle budget.
  - "uv" unwraps and packs.
  - "bake" bakes PBR maps, from a high-poly when you have one.
  - "rig" copies a base character's skin weights onto a cosmetic mesh.
  - "retarget" moves animations from another skeleton (Mixamo, Rigify and UE names are matched).

  Each one exports a `.glb` for Godot and reports triangle, material and bone counts against the budgets.

**Into Godot, in one command.**
- `art_godot_skin` installs a finished skin in the Godot 4 project as an equippable item:
  - It copies the `.glb`, its textures and an icon into `assets/skins/<character>/<id>/`.
  - It writes one ORMMaterial3D per weathering stage.
  - It adds the skin to `data/skin_manifest.json` (id, character, slot, tier and rarity, model, materials, icon, stats, triangle and bone counts).
  - It keeps a `SkinRegistry` autoload: `SkinRegistry.equip($Relay, "relay_chest_aegis_epic", "battle")` puts the skin on the child node named after its slot (a BoneAttachment3D works). A rigged skin binds to the character's skeleton instead.
- `art_skin_pipeline` makes a skin from one brief ("a Santa hat for Relay, red velvet and white fur") to an equippable item in Godot. Give it as much of the brief as you can: the theme, the colour palette, the materials (carbon, gold, glowing runes), what changes on the silhouette, and up to 4 reference pictures. It works in four passes, and stops after each one so you can approve it or say what to change:
  1. **Concept art** for each variant.
  2. **The mesh**: the piece you made in Tripo or Meshy, cleaned to the triangle budget, UV-unwrapped and rigged onto the character's base rig (say once that Relay builds on `Relay_CarbonSkin.glb` and it's remembered). For a `full_body` skin with no mesh, the base rig itself is re-skinned.
  3. **Textures**: a PBR material per variant, weathering stages, put on the mesh.
  4. **Effects and sounds**, and a last look from the in-game camera. Approving this installs the skin in Godot and saves its settings as a template the next skin can reuse.

  Ask for `pass: "all"` to run every pass in one go.
- **What players see comes first.** Every skin is held to one rule, kept in `codev-studio.json` under `skin_quality`: anything the player can see must look perfect (face, hair, outer armour and clothing, hands, weapon, back and underside), and hidden geometry is low priority. The concept prompts ask for it, and the mesh and texture passes are checked with `art_mesh` op "review": Blender renders the skin from the front, back, both sides, top and below, plus a face close-up and the in-game camera, and checks what a player could see for holes, faces turned inward, stretched textures, pink "missing texture" patches and empty views. It also counts the triangles nobody can see (`drop_hidden` removes them so the budget goes where players look). What can be fixed is fixed and checked again, up to two rounds, before you're shown anything. A pass that still fails is held back with the list of problems, and you only get it if you say to keep it as it is.
- **ComfyUI on a rented GPU.** ComfyUI doesn't have to run on your computer. Start a ComfyUI pod on RunPod and tell the agent its address (`https://<pod-id>-8188.proxy.runpod.net`); it saves it as `comfyui.url` in `codev-studio.json`. `CODEV_COMFYUI_URL` in `.env` works too, and `CODEV_COMFYUI_TOKEN` sends a login token if the pod needs one. Pictures go to the pod and back, and nothing else leaves your computer.
- Folders, slots and tiers are in the `godot` section of `codev-studio.json`.

**On canon.** The art tools read the universe bible: the Chronicler vault in `lore/` and Story Studio's `game_data/story_bible.json` (set other places in the `lore` section of `codev-studio.json`). When a brief names a character, item, place or faction, or an alias from a note's `aliases:`, `art_generate` and `art_skin_pipeline` add how it looks (its Appearance or Description) to the prompt and say so in the reply, so a skin for Relay starts from Relay's canon look. Pass `lore: false` to skip it. `art_lore` lets an agent, Claude Code or Cursor read an entry first.

**Layer 4: marketing.**
- `art_playable_ad` builds an offline, single-file MRAID playable (reveal, equip, runner or spin template) ending on a store card.
- `art_reframe` expands key art to 9:16, 1:1, 4:5, 16:9, 1.91:1 and more without stretching it.
- `art_cutout` removes backgrounds in batches, and `art_upscale` upscales 2x or 4x.
- `art_audio` says barks with Piper, applies robot/mech/radio/helmet/hologram voice filters and makes sound effects.
- `art_voice_clone` only clones a voice whose owner agreed. You're asked every time, and consent is logged. XTTS-v2's licence is non-commercial.

**Layer 5: the bridge and the studio's memory.**
- `codev-studio.json` in the project holds the art direction, saved styles, triangle budgets per category (Godot 4 mobile to start), texture size, bone and material limits, the naming pattern, output folders and free-text notes. Every art tool follows it, and `art_rules` reads and changes it.
- `codev-mcp.js` serves all the art tools and the Godot/Blender tools to Claude Code, Cursor or Claude Desktop, with those rules as its instructions:

```
claude mcp add codev -- node C:\path\to\CoDev_cloud\codev-mcp.js --workspace C:\path\to\game
```

Tests: `node --test tests/creative.test.js` (stand-in ComfyUI, Blender and trainer; the Python tests run when numpy and Pillow are installed).

### Cloud 3D worker (no server to rent)

The 3D steps can run on GitHub's computers instead of yours, through `.github/workflows/cloud-3d.yml`. It's free on the GitHub account you already have (public repos have no limit; private repos get 2,000 free minutes a month), so skins keep getting made with your PC and phone off.

- **What runs there (CPU):** every `art_mesh` op: cleanup to the poly budget, UVs, PBR baking, texturing, rigging, retargeting and the all-angles review. Reviews render with Cycles on the CPU. A job takes a few minutes longer to start than local Blender, because the runner downloads Blender first (it's cached after the first run).
- **How CoDev uses it:** set `CODEV_CLOUD_REPO` and `CODEV_CLOUD_TOKEN` in `.env` (a fine-grained token for that repo with Contents and Actions set to Read and write). `art_mesh` then runs in the cloud when Blender isn't on the computer, or every time with `CODEV_CLOUD_3D=always`, or for one call with `where: "cloud"`. `art_skin_pipeline` goes through `art_mesh`, so its mesh and review passes use the cloud too. The mesh and its maps travel in a temporary draft release that CoDev deletes once the results are back in the project.
- **By hand, from the GitHub phone app:** Actions → Cloud 3D worker → Run workflow, paste a link to a `.glb`/`.fbx`/`.obj` (a Tripo or Meshy export) in `mesh_url`, pick the steps (`cleanup,uv,review` by default) and the budget category. The cleaned model and review renders are attached to the run as `3d-results`.
- **What needs a GPU:** concept art in ComfyUI (FLUX, SDXL, inpainting, try-on) and LoRA training. GitHub has no free GPUs, so those need a pay-as-you-go GPU server such as a RunPod ComfyUI pod: point `CODEV_COMFYUI_URL` (or `comfyui.url` in `codev-studio.json`) at it. Without one, concepts use the free Pollinations service.

Tests: `node --test tests/cloud-worker.test.js` (stand-in GitHub). Every push that changes the pipeline runs the workflow's self-test, which cleans up, unwraps and reviews a test mesh in real Blender.

## Agent sandboxes and change review

On a computer (the Windows app, or `server.js`), agents can work in a sandbox instead of on the project folder itself. The code is in `desktop/sandbox/`.

- **Staging copy.** Each sandbox is a copy of the project (without `.git`, `node_modules`, `build`, `dist` and the like) in a temporary folder. Agents' `write_file`, `edit_file` and `delete_file` change only that copy. A project too big to copy (over 5,000 files or 200 MB) is staged file by file instead: agents read the real project, and a file is copied into the sandbox the first time they change it. Commands don't run on such a project, since a container would see only the changed files. Hidden files and folders (`.env`, `.git` and anything else whose name starts with a dot), env files like `production.env`, key and certificate files (`.pem`, `.key`, `.pfx`, `.p12`, `.keystore`, `.jks`) and `secrets.*` / `credentials.*` are never copied, and agents can't list, read or write them, so API keys stay out of their reach.
- **A container per agent.** `run_command` runs inside the agent's own Docker container, which sees only the staging copy, mounted at `/workspace`. Containers have no network (unless allowed), no Linux capabilities, a read-only system, 2 GB of memory, 2 CPUs and at most 256 processes. They're removed when the review is done, after 15 idle minutes, and when CoDev closes. The default image is `node:22-bookworm-slim`; set `CODEV_SANDBOX_IMAGE` (for example `python:3.12-slim`) or `CODEV_SANDBOX_NETWORK=bridge` to change that.
- **Review before anything reaches the disk.** CoDev shows the changes as a git diff, file by file, with a syntax check for each: JSON is parsed, JavaScript goes through `node --check`, the inline scripts of HTML pages too, and Python through `ast.parse`. Nothing is executed for the check. You approve or reject files; a file whose check failed can't be approved. A file is also held back if it changed in the sandbox after you reviewed it, or if you changed it on disk since the agent started.

Without Docker, the staging copy and the review still work, and `run_command` runs on your computer instead, in the staging copy (never your real folder), with CoDev's own keys removed from its environment. There's no container around it, so CoDev asks you before each command unless it's a plain test, build or check step of the project's own tooling (`npm test`, `npm run build`, `pytest`, `dotnet build`, `cargo test`, `git status` and the like, with no `&&`, pipes or redirects) and **Run file edits and commands without asking me first** is on. Docker stays the safer choice: when it's running, commands go to the container as before. The status says whether Docker is missing or just not running. The Android app and the web version have no sandbox, since a phone or a browser tab can't run Docker.

Tests: `node --test desktop/sandbox/test/sandbox.test.js` (the container tests run when Docker is running).

## Files, scraping, parallel workers and wide research

Agents finish jobs as real products, not text to copy:

- **Native files.** `create_spreadsheet` makes an Excel workbook (`.xlsx`) with several sheets, working formulas (also across sheets), currency, percent and date formats, a styled header with filters and frozen panes, and an optional totals row. CoDev also works out the common formulas itself (arithmetic, `SUM`, `AVERAGE`, `MIN`, `MAX`, `COUNT`, `ROUND`, `IF`, `IFERROR`...), stores the results so phone and mail previews show numbers, and tells the agent each formula's value, so a wrong range or a `#DIV/0!` is fixed before you open the file. `create_slides` makes a 16:9 PowerPoint deck (title, section, bullets, table, big-number and column slides, five color themes, speaker notes). `create_document` turns Markdown into a Word document (headings, lists, tables, quotes, code). `create_csv` writes a CSV that Excel opens with the right characters. `create_web_app` builds an app, site, dashboard or game from its files, checks every script for syntax errors and every link for missing files, and hands you a live preview (in a sandbox that can't reach CoDev or its storage) and a `.zip` ready to drag onto Netlify Drop or upload to GitHub Pages. Each file shows under the reply: tap it to preview, download, or share it on the phone. Everything is built on your device by `mobile/www/agent-ui/file-builder.js`, with no library, server or upload.
- **Run code in the browser.** `run_code` runs Python or JavaScript inside the page itself, on the web version and in every app, with no server and no key. Python is Pyodide, downloaded from jsDelivr the first time (about 10 MB, then cached), with numpy, pandas, matplotlib, scipy, scikit-learn and sympy loading on import. Files attached in the chat are in `/data` (spreadsheets as CSV), matplotlib charts show under the reply, and files saved in `/out` become downloads. JavaScript runs in a worker with no page, cookies or keys. Each run has a time limit (30 seconds by default, up to 120); a run that goes over is stopped. Agents are told to get live facts with `web_search` rather than from the code (`mobile/www/agent-ui/code-runner.js`; `tests/code-runner.test.js` runs the Python tests when `CODEV_PYODIDE_DIR` points at an unpacked `pyodide` npm package).
- **Web pages into tables.** `browser_extract` (in the agents' browser on the computer and on the phone) reads the rendered page after its scripts ran and finds the data on its own: schema.org data (products, offers, events, jobs, places), tables and ARIA grids, and repeated cards like product grids, search results and listings. Ask for fields (`name`, `price`, `rating`, `url`...) and it maps them by name and by what the values look like. It follows **Next** links and buttons for several pages, presses **Load more**, scrolls infinite feeds, and drops duplicate rows. When a saved selector stops matching because a site was redesigned, it finds the data again and says so. It doesn't solve CAPTCHAs or get around bot checks: a page that shows one is handed to you in the live view. All rows are kept as a dataset (`list_datasets`) that `create_spreadsheet` and `create_csv` take directly, so the agent never retypes them (`mobile/www/agent-ui/page-extract.js`).
- **Planner and parallel workers.** For a job with separable parts, the agent plans it and calls `delegate_tasks`: worker agents with the same tools (each with its own browser, starting signed out) run the parts at the same time, steps that need other steps' results wait for them, and each result is checked against what it was meant to deliver. A result that falls short, or a worker that hit an error, is retried once with the problem spelled out so it tries another source or method; tasks whose prerequisites failed are skipped and reported. The agent's card shows the board of tasks while they run. Up to 2 workers at a time on Groq, 4 on OpenRouter and 5 on Anthropic, within the spending limits: CoDev starts no new worker once the task or daily limit is reached.
- **Wide research.** `wide_research` fills the same fields for many items at once (companies, products, people, schools, stocks...), 3 to 8 at a time by provider and up to 20, 60 or 100 items. Give it the items, or `discover` ("the 30 largest US credit unions") and it builds the list from the web first. Each item gets a search, its best pages read, and a row filled from those sources only, with the sources kept; an item with gaps gets a second, targeted search, and what the sources don't give stays empty instead of guessed. The table is a dataset for a spreadsheet, and the report says how complete each field is (`mobile/www/agent-ui/task-runner.js`).

Tests: `node --test tests/file-builder.test.js tests/page-extract.test.js tests/task-runner.test.js tests/made-files.test.js`.

## Agents' web browser

On the Windows app and `npm start`, agents get a headless Chromium of their own (Playwright): `browser_navigate`, `browser_click`, `browser_fill`, `browser_press_key`, `browser_get_text` (rendered text, accessibility tree or HTML), `browser_wait_for`, `browser_screenshot` and `browser_close`. Each agent has a separate browser profile (cache, cookies, local storage), kept in your app-data folder (`codev-server/browser-profiles/<agent>`, or the Windows app's own data folder), never in the repo. A site you sign in to in an agent's browser, from the live view or through the agent, stays signed in next time, even after a restart. Agents never see each other's sign-ins. **🧹 Forget sign-ins** in the live view deletes the shown agent's profile. Set `CODEV_BROWSER_KEEP_SIGNINS=0` in `.env` to go back to temporary profiles that are deleted when the browser closes. An agent's browser that nobody has used or watched closes after 15 idle minutes, but its profile stays. A browser you've opened, driven or been handed in the live view is yours: it stays open whether or not an agent is using it, isn't closed to make room for another agent's, and an agent's `browser_close` leaves it open. **⏻ Close browser** in the live view closes it. They can test your local dev server (`http://localhost:5173` and so on) but can't open CoDev's own server or helper.

The browser is Playwright's Chromium (`npx playwright install chromium`, which `npm run setup` does), or else the Edge or Chrome already installed. Set `CODEV_BROWSER_PATH` to use a specific one.

**Saved logins.** Add them under **Settings → Agents' web browser & saved logins**. They are encrypted on your computer, never in the repo or the page's storage: with Windows' data protection (DPAPI) in the Windows app's data folder, or for `server.js` in `%APPDATA%\codev-server` (`~/.config/codev-server` elsewhere) with `CODEV_VAULT_KEY` as the passphrase if you set it, otherwise DPAPI on Windows or a key file only your user can read. Agents see only names, sites and user names. `browser_login` types the password into the login's own site itself, `browser_save_session` keeps a signed-in site's cookies, and `browser_load_session` puts them back in a later task. CoDev asks you every time any of these three is used, even with *Run file edits and commands without asking me first* on.

**Signing in to Google and similar sites.** Agents' browsers present themselves as the ordinary Chrome or Edge they are (no "HeadlessChrome" user agent, no `navigator.webdriver`, Chromium's `AutomationControlled` feature off), so sites are less likely to treat them as scripts. Google can still refuse a sign-in in a browser that's being driven remotely. The reliable way is to sign in yourself: open the agent's live view, take over, sign in, hand back, and ask the agent to save the session (`browser_save_session`). Later tasks load it with `browser_load_session`, and CoDev asks you each time, so no agent is signed in to your account without your say-so.

**Live view.** Press **🖥️ Live view** in the header to watch an agent's browser as it works. Click, scroll or type in it to take over (on a phone, tap to click and drag to scroll): you keep control until you press **Hand back**. Meanwhile the agent isn't blocked: its reading tools read your page, and anything it does (navigating, clicking, typing) happens in a background tab of the same browser, with the same sign-ins, that starts on your page. Your tab is never touched, and handing back shows the agent's tab. The address bar and back/forward/reload buttons work while you drive. The same live picture also shows in the card of the agent that's using the browser, in the agents list: click and type on it there to take over, ✋/↩️ to take over or hand back, and ⤢ to open the full view. A side panel shows the page's console messages and errors, its network requests (address and status only, no headers or bodies) and a summary of its DOM changes. The picture is Chromium's own screencast over the DevTools protocol, so it needs no VNC, X server or Docker: the browsers run on your computer.

**Browsing yourself.** Pick any agent in the live view's list, even one whose browser isn't open, and type in the address bar: a full address, a bare domain (`espn.com`), a shortcut (`outlier`, `espn`) or words to search for (DuckDuckGo). That opens the browser with you in control, so you can search, sign in or set up a page before the agent starts. A page that doesn't load, returns 404, or turns out to be a parked "this domain is for sale" page (GoDaddy, Sedo, Afternic…) opens with a warning instead of passing as the real site. When an agent's `browser_navigate` or an Outlier scrape lands on one (or Outlier redirects to its sign-in page), the browser isn't closed: it stays open on that page, paused and handed to you in the live view (which opens on it), and the agent is told to wait; it can't close a paused browser, and idle browsers that are paused aren't closed either. Fix the address or sign in, then press **Hand back**. Addresses on outlierbet.com (and similar look-alikes) always go to Outlier's real sign-in portal, https://app.outlier.bet/login. On CoDev's server the list also has **📈 Outlier (signed in)**: the Outlier pipeline's own browser with your saved sign-in. Browse it yourself (or press **🖥️ Browse** in the Outlier view, which opens it at Outlier's sign-in portal, https://app.outlier.bet/login), then **📄 Read this page** adds the props on the open page to the analysis without taking the browser from you; **Scrape & analyze** reads your configured pages in a background tab while you browse. Agents can run the same extraction on their own browser with `outlier_extract_page`, never on the signed-in one.

**On the Android app.** Agents get a browser on the phone too, with the same tools, live view and saved logins. It is the phone's own browser engine (Android WebView) running inside CoDev, out of sight while you chat, so nothing runs on a computer or in the cloud. Tap the 🖥️ computer icon to watch an agent's browser, or to open one yourself on a search page with no task running. **✋ Take over** puts the real browser over CoDev, full screen: tap, scroll and type with your own keyboard (and your password manager), then press **↩ Hand back** at the top, or the phone's back button on the first page. While you have it, the agent keeps working in a background tab, as on the computer. Sites you sign in to stay signed in between tasks and restarts. On a phone the agents share one set of sign-ins (sign in once, every agent can use it), kept apart from CoDev's own storage where the phone's WebView supports separate profiles (Android System WebView 128 or newer). **🧹 Forget sign-ins** signs every agent's browser out. Saved logins are encrypted with a key in the phone's secure key store, and the app types the password into the login's own site itself. `browser_save_session` and `browser_load_session` aren't on the phone, because sign-ins already stay. Screenshots show the visible part of the page and aren't saved to a folder. Some sites, Google's own sign-in among them, refuse to sign in inside an app's built-in browser; for Gmail use **Settings > Google apps**, which signs in through the phone's normal browser, and for cloud files **Settings > MEGA cloud**.

A browser tab with no CoDev server behind it has no browser tools: a web page can't start a browser of its own.

## Sandbox and change review

When CoDev runs from `npm start` (or the Windows app) with a project folder, the chat's **🧪 Sandbox & Review Changes** mode is available and on by default. Each agent then works on a staging copy of the project, in its own Docker container when Docker is running, and nothing reaches your files until you approve it:

- After a task, a review screen lists every changed file with its diff and syntax check. Files that fail the check can't be approved; untick any file you don't want.
- **Approve & save** writes the ticked files, **Reject all** throws the changes away, and **Keep for later** leaves them waiting under **📝 Review changes** in the header.
- Without Docker, agents still edit the staging copy and run code on your computer in that copy, asking you first for anything but a plain test or build step. On Android and on the web the mode is greyed out and agents edit as before.

The page code is `mobile/www/agent-ui/` (`agent-client.js` talks to the `/agent/*` routes and `/agent-tools`, `diff-review.js` is the review screen).

## Testing the agent setup

`npm run test:agents` runs the agent tests:

- `tests/agent-client.test.js`: the diff parser, review model and API client (no setup needed).
- `tests/agent-ui.test.js`: the page's sandbox mode and review screen in headless Chromium, against a stand-in server (needs Playwright and Chromium, Chrome or Edge).
- `tests/secret-files.test.js`: the Windows app's and the Python helper's folder tools never show agents `.env` or other files that can hold keys (the helper part needs Python).
- `tests/agent-integration.test.js`: starts the real `server.js` with a throwaway project, sends a sample coding prompt through the page, checks the diff gate (bad files blocked, nothing written before approval, nothing written on reject), runs commands in an ephemeral Docker container and checks it's removed afterwards, then runs a headless browser task against the page the agent saved.

Each test that needs Docker, Chromium or a server feature that isn't there is skipped with the reason, so the suite also passes on a computer without them. On Windows, start Docker Desktop and run `npm run setup` first to test everything. The model is scripted in these tests, so no API key is needed.

## Anthropic API key

`server.js` reads the key only from the `ANTHROPIC_API_KEY` environment variable at startup; never paste it into the code. Either:

- copy `.env.example` to `.env` next to `server.js` and put your key in it (`.env` is gitignored), or
- set it on Windows with `setx ANTHROPIC_API_KEY "sk-ant-..."` in a Command Prompt, then open a new window before running `start-codev.bat`.

If the key is missing, the server starts with a note saying so; if it's set but doesn't look like an Anthropic key, the server stops and tells you.

## Using Anthropic (Claude) as the AI provider

In Settings, pick **Anthropic** under *AI provider*. The app uses `claude-haiku-5-5`.

- On Android, the Windows app or any browser, paste your Anthropic key (it starts with `sk-ant-`) into the **Anthropic API Key** field. It is stored on that device only and sent straight to api.anthropic.com.
- When you run `npm start` and `ANTHROPIC_API_KEY` is set, you can leave that field empty: the page sends its requests to `server.js`, which adds the key and passes them on, so the key never reaches the browser.

Anthropic has no speech-to-text, so in the Windows app (and browsers whose own speech recognition fails) the mic button needs a Groq key (free) or an OpenAI key (about $0.18 an hour of talking with `gpt-4o-mini-transcribe`) in Settings. With both, Groq goes first and OpenAI takes over if Groq fails. The Android app uses the phone's own speech recognition and needs no key.

## "System Error: Failed to fetch"

This means the request never reached Groq (api.groq.com). Check that the computer is online, and that a firewall, antivirus web shield, VPN, proxy or ad blocker isn't blocking api.groq.com. A wrong API key shows a different error from Groq itself.

## MCP servers

CoDev connects to external MCP servers with the official SDK (`@modelcontextprotocol/sdk`). Add them under **Settings → Web grounding & local tools → MCP servers**, in the same `mcpServers` JSON most MCP servers document:

```json
{ "mcpServers": {
    "files":  { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\code"] },
    "remote": { "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer ..." } } } }
```

Then press **Save & connect**. Each server's tools reach the agents as `<server>__<tool>`, and its resources through `mcp_list_resources` / `mcp_read_resource`.

| Where CoDev runs | `command` (stdio) servers | `url` servers |
| --- | --- | --- |
| Windows app | yes, started by the app | yes |
| Browser via `start-codev.bat` / `npm start` | yes, started by `server.js` | yes |
| Android app | no: a phone can't start them | yes (Streamable HTTP; no CORS needed) |
| Browser from anywhere else | no | yes, if the server allows the page's origin (CORS) |

A `url` server is tried with Streamable HTTP first, then the older HTTP+SSE; set `"type": "http"` or `"sse"` to pick one. To use a stdio server from the phone, run it on a computer behind an HTTP MCP server or proxy and give the phone its `url`.

The shared client code is `mobile/www/mcp/mcp-hub-core.js`; `desktop/mcp-hub.js` adds stdio for the Windows app and `server.js`, and the page loads a browser build of the SDK from `mobile/www/vendor/mcp` (rebuild it with `cd mobile && npm run build:mcp-sdk`).
