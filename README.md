## Overview

This project serves the work-status display pages and combines Slack-derived status with Home Assistant updates. AHK sends allowlisted Slack status commands and Teams call heartbeats to this server; Slack user tokens and Slack API calls stay server-side.

The Teams heartbeat integration keeps displaying "Meeting" when a Teams meeting runs long and Slack status changes back to "Working". AHK detects Teams windows only on the work laptop and reports the call state to this service.

### Teams integration

The service exposes an endpoint at `/api/teams-call` that accepts a JSON body like:

```json
{"inCall": true}
```

When the endpoint receives a heartbeat, the server marks the Teams override as active and displays a meeting-style status until the heartbeat stops arriving or expires. The endpoint is protected by `WORK_STATUS_CALLBACK_SECRET` when configured. The Slack status endpoint requires this secret and returns `503` if it is not set.

A companion AutoHotkey (AHK) script in the user's local automation project sends the Teams call state to this service. That script is the source of the heartbeat traffic into this server.

# Work Status (Server App)
This is the server-side part of my work-from-home status indicator project that shows my Slack status on an old Android phone mounted on a wall outside of my home office, as well as on a phone sitting on my office desk that shows some additional information. This Node Express app serves simple web pages to those phones.
My repo [`work-status-android`](https://github.com/brianekummer/work-status-android) contains the very simple Android app that runs on my Android phones.

## App Features
- It combines Slack status and presence from my work and home accounts to choose what to display on the phones. Profile changes can arrive through account-specific Slack Socket Mode connections; presence is polled on a configurable schedule.
    - This mapping of status/presence is stored in a csv file
    - It has a webhook that Home Assistant calls with updates. This means there is no polling of Home Assistant.
- I have two phones- one outside of my office and another on my office desk
    - The wall phone displays an emoji, a description, and the last updated time
    - The desk phone also shows
        - The time in 12 hour, 24 hour, and UTC
        - The status of my washer, dryer, and thermostat, as well as an icon to denote heating/cooling/fan
- When I am on PTO, if I add an Outlook calendar entry with OOO status, the Outlook app installed on my Slack will change my Slack status to "Out Of Office - Outlook Calendar", and my work status phones display that as the "no entry" emoji for that duration- usually midnight to midnight.
    - Since I don't like that, this code sees that Slack status, and if I'm OOO for at least x hours, it changes my Slack status to "PTO" with the palm tree emoji. The status phones then blank out and my co-workers see a nicer "PTO" status and palm tree emoji.

## Terminology
- Emoji - A Slack status, such as :8bit:
- Emoji image - The file/image that will be displayed for a status condition, such as 8bit_1.png, 8bit_2.png, 8bit_2.gif, ...
- Combined Status - Combination of Slack and Home Assistant status

## Getting Your Slack Security Token(s)
(These steps are from memory and should be close to correct, but may be missing things)
You need to define an app in Slack to get a security token which you can use to make calls to the Slack API via HTTP GET and POST. Slack has lots of good API documentation, and a "Tester" with each API command that lets you test the command and get real values back.
  - The "User OAuth Token" you'll get will start with `xoxp-`
  - You'll need to log into your work Slack and do this for your work account
  - If you're also using a home account, you'll also need to login to that and repeat these steps
  - Slack's Socket Mode receives Slack Events API profile status changes over a WebSocket, but does not provide presence updates, so the app still polls presence.
- First sign up for the Slack developer program at https://api.slack.com/docs/developer-sandbox
- Go to https://api.slack.com/apps to define your app
- On the left toolbar, under Features, is the "OAuth & Permissions" section
    - Add user token scopes `users.profile:read`, `users:read`, `users.profile:write`, and `users:write` for status reads, presence reads, and server-owned updates.
    - At some point you'll get your "OAuth Tokens" at the top of the page - that's your security token
    - Click the "Install to xxxxx" button to install it into the Slack workspace and make it active

## Technical Details
- General strategy
    - The mappings of status/presence for work and home are stored in the file `status-conditions.csv`, which is read upon startup, and a watcher re-reads whenever it changes. This avoids the need to restart the application for those changes to take effect.
    - Work-account and home-account presence are polled on separate configurable schedules. By default, work presence is checked every two minutes during weekday active hours and not on a schedule outside those hours; home presence keeps its existing 30-second/5-minute cadence.
    - Work and Home profile changes can each arrive through their account's `user_change` Socket Mode connection; a slower reconciliation poll recovers from missed events.
    - AHK sends an allowlisted status key, target account list, and optional presence to `/update-slack-status`. The server validates the command and performs the Slack API writes. AHK does not hold Slack user tokens or format Slack API requests. Move any custom `SLACK_STATUS_*` values from AHK to the server environment.
    - `StatusController` pushes updates and keepalives to clients using Server Sent Events (SSE)
    - Font AwesomeAdd comment
       - Font Awesome is used to display the icon denoting heating/cooling/fan on the desk page
       - Font Awesome now requires an id because there is a free tier, which I'm using
       - I have an account id that must be included in the HTML's script tag
- Endpoints
    - The favicon is NOT returned by /favicon.ico
    - The desk phone is accessed by /desk
       - Because I need to include my Font Awesome account id in the HTML, and I don't want to hard-code that and check it into GitHub, I must inject that into the HTML, so I'm using Mustache to do that
    - The wall phone is accessed by /wall
    - The wall and desk phones make a call to /api/status-updates to initiate getting status updates streamed to them
    - Slack profile change events arrive over a Socket Mode WebSocket
    - The webhook that Home Assistant calls is /api/home-assistant-update
    - AHK sets Slack status through the authenticated `/update-slack-status` endpoint. Commands refresh both accounts' presence before updating the display; Socket Mode events and scheduled polling maintain profile and presence state between commands.
- Slack Socket Mode setup
    - Configure each Slack workspace/account's app independently: subscribe to `user_change`, enable Socket Mode, and create an app-level token (`xapp-`) with `connections:write`. Events include status fields but not presence; presence still needs to be queried ([Slack event docs](https://docs.slack.dev/reference/events/user_change), [status and presence docs](https://docs.slack.dev/apis/web-api/user-presence-and-status)).
    - Work uses `SLACK_APP_TOKEN_WORK` and `SLACK_USER_ID_WORK`; Home uses `SLACK_APP_TOKEN_HOME` and `SLACK_USER_ID_HOME`. Each connection filters to its configured user ID.
    - Configure `WORK_STATUS_CALLBACK_SECRET` on the server and the same value as `AHK_WORK_STATUS_SERVER_SECRET` in AHK. This shared secret protects both AHK callbacks.

- NPM packages
    - `body-parser`, for parsing the body of the webhook data from Home Assistant
    - `@slack/socket-mode`, for receiving Slack events over Socket Mode
    - `csv-parser`, for parsing status-conditions.csv
    - `express`, for coding simple web pages
    - `glob`, for reading the list of files in /public/images folder
    - `luxon`, for date formatting, instead of momentJS
    - `mustache-express`, for templating HTML. I specifically need it to inject my Font Awesome account id into the desk phone's HTML.
    - `node-watch`, for watching if the status conditions file changes, so we can pickup any changes to that file without requiring an app restart
    - `typescript`, duh, for TypeScript
    - `winston`, for logging
    - `winston-daily-rotate-file`, for easily implementing rotating log files
- HTML/CSS decisions
    - I am using old Android phones to display these web pages, and for simplicity, I am not even logging those phones into a Google account
        - This means the WebView component (embedded Chrome browser) doesn't have any updates, and it's the original stock version that shipped with the phone, which means many newer HTML and CSS features are unavailable
            - An example is CSS nesting
            - I could look into using a polyfill or SASS, or log those phones into a Google account so the WebView can be updated, but it's not currently worth it to me
- Required environment variables
    - `SLACK_TOKEN_WORK`, is the Slack security token for my work account
    - `SLACK_TOKEN_HOME`, is the Slack security token for my home account, optional
    - `SLACK_WORK_POLLING_ACTIVE_SECONDS`, work-account presence polling interval on weekdays during active hours; defaults to 120 seconds
    - `SLACK_WORK_POLLING_INACTIVE_SECONDS`, work-account polling interval overnight and on weekends; defaults to 0 (disabled)
    - `SLACK_HOME_POLLING_ACTIVE_SECONDS`, home-account polling interval on weekdays during active hours; defaults to 30 seconds. If Home Socket Mode is disconnected, profile and presence are both polled at this interval.
    - `SLACK_HOME_POLLING_INACTIVE_SECONDS`, home-account polling interval overnight and on weekends; defaults to 300 seconds. If Home Socket Mode is disconnected, profile and presence are both polled at this interval when polling is enabled.
    - `SLACK_POLLING_START_TIME`, weekday active-hours start in `HH:mm` local time; defaults to `07:00`
    - `SLACK_POLLING_END_TIME`, weekday active-hours end in `HH:mm` local time; defaults to `19:00`
    - `SLACK_POLLING_TIMEZONE`, optional IANA timezone for the schedule; defaults to the server's local timezone
    - `SLACK_STATUS_RECONCILIATION_SECONDS`, how often to re-fetch each connected Socket Mode account's profile; defaults to 21600 seconds (6 hours)
    - `SLACK_RECONNECT_ERROR_TIMEOUT_SECONDS`, how long a Socket Mode connection can remain disconnected before logging an error; defaults to 45 seconds
    - `SLACK_APP_TOKEN_WORK` and `SLACK_USER_ID_WORK`, both required to enable Work Socket Mode profile events.
    - `SLACK_APP_TOKEN_HOME` and `SLACK_USER_ID_HOME`, both required to enable Home Socket Mode profile events.
    - `WORK_STATUS_CALLBACK_SECRET`, required to authorize AHK status commands and also used to protect Teams callbacks when configured.
    - `SLACK_TOKEN_WORK` and optional `SLACK_TOKEN_HOME` need `users.profile:read`, `users:read`, `users.profile:write`, and `users:write` scopes.
    - Profile reconciliation defaults to every six hours; reconnects and explicit refreshes trigger an immediate profile fetch.
    - `LOG_LEVEL`, is the logging level- code uses `ERROR`|`INFO`|`DEBUG`

## Technical Oddities/Issues
These are things that are a little odd, but I'll live with them because fixing them is too much work, or causes other oddities I'd rather not live with.
- Because I am no longer polling Home Assistant, when this application starts, there is no Home Assistant data until it sends the next update. This could be a minute, or maybe 45 minutes, depending on what's happening. In this case, the desk phone will show the waster/dryer/thermometer icons but no text until the next time Home Assistant pushes an updated status.
- For changing OOO to PTO status, when this code sees that I'm OOO for x hours, it changes my Slack status to PTO. This happens as soon as this code sees that my Slack status has changed to "Out Of Office - Outlook Calendar" through an event or scheduled poll.
    - In Outlook, if you delete that calendar entry during your PTO (maybe I take a half day instead of a full day), the Outlook app in Slack doesn't clear your status.
    - This is a little odd, but is such a minor issue that it's not worth coding for.

## Building
Use Node.js 24 or newer (the server was updated to Node.js 26 LTS). Install dependencies with `npm ci`, then use `npm run build` and `npm run lint`.

## Running Locally
Use the shell script `start-service.sh`, which optionally takes the desired log level (`INFO`|`DEBUG`|`ERROR`) as its only parameter

## Useful Tools
- https://ezgif.com/split takes an animated gif and splits it into individual frames. I use this to create an un-animated image to display on my desk phone, since I don't want animation there.