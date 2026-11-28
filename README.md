# Desk Buddy

Read-only phone app (PWA) for following a paper-trading desk. The `gh-pages` branch holds the
built site and a sanitized `data.json` (demo account, identifiers stripped). It is generated
automatically; do not edit it by hand.

`control/desk_switch.json` is the app's single switch: `"entries": "off"` asks the bots to stop
opening NEW trades. It cannot close or open trades, change paper/live, or move money.
