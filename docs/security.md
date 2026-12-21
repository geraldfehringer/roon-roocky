# Security, accounts and Roon terms

roocky is a test bench, not a Roon device. It only uses the public, documented
interfaces that Roon offers to everyone.

## What roocky does with your Roon account

Nothing. Your Roon subscription stays signed in on your Roon Core. roocky never
asks for, stores or transmits Roon account credentials.

- **Extension API.** You approve roocky once under *Settings › Extensions* on
  the Core. The pairing token the Core returns is kept only in your browser's
  `localStorage`. Clear the site data for roocky in your browser to remove it,
  and remove the extension on the Core.
- **Roon Bridge.** Bridges need no login. The Core lists them as audio devices
  once they are on the same network.

## Roon OS web interface (read-only)

The **ROCK OS health** panel asks the probe to read five status pages from the Roon OS web
interface on port 80: `/1/getstate`, `/1/temp`, `/1/datausage`, `/1/netdiag` and `/1/nethistory`.
The probe only knows these paths, only sends `GET`, reads them one after another, and caches each
answer for 10 seconds. The device serial number is dropped before anything reaches the browser.
The web interface also offers actions such as reboot, reinstall or formatting storage. roocky has
no code path to any of them.

## Rules for contributors

- Never commit credentials, tokens, `.env` files, IP addresses, hostnames or
  other details of a private network. Use generic examples such as
  `192.168.1.50`. `.env` is git-ignored; copy `.env.example` instead.
- Never log Extension API tokens or put them into Docker images.
- Do not redistribute Roon software. The bridge lab downloads Roon Bridge from
  Roon's official servers when you build it locally. Do not push images built
  from `bridge-lab/` to any public registry.

## Why roocky does not emulate RAAT devices

RAAT is a closed protocol, and the Roon Ready SDK is available only to
manufacturers through Roon Labs. Community reverse-engineered RAAT endpoints
exist, but they are young and incomplete. A failure in one of them can't be told
apart from a failure in the Core under test. roocky therefore runs the official
Roon Bridge with output limits matching each profile, and labels these as
*profiles*, never as the real certified products. roocky does not claim Roon
Ready certification or any affiliation with Roon Labs or the named
manufacturers.

## Reporting a security issue

Please open a private security advisory on the GitHub repository instead of a
public issue.
