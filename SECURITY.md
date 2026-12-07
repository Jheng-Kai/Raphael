# Security Policy

## Reporting a vulnerability

Report a vulnerability privately through
[GitHub Security Advisories](https://github.com/Jheng-Kai/Raphael/security/advisories/new), never in a public
issue. Raphael has no bug bounty program.

A useful report includes:

- What happens, and what an attacker gains.
- The affected part, by file path and lines when you know them.
- The Raphael version shown in About, and the operating system with its version.
- Steps that reproduce it on the latest release or on `main`.

## Supported versions

Only the latest release gets fixes. A fix ships in the next release, which the app installs from About or
through automatic updates.

## Scope

Raphael is a desktop app for one person. Members act with the access of the account that runs the app, inside
the permission mode chosen for the conversation.

In scope:

- A stored sign-in, contact or card value that reaches model input, a tool result, a log, the history, a
  notification or a screenshot.
- A member's command or file tool that reads the secret stores or writes Raphael's own data (the database, the
  vault, keys, settings).
- An action that goes ahead without the question its permission mode, or a safety rule set to "Ask first",
  calls for.
- A sign-in, a typed secret or a payment that a member completes by itself.
- An update or a member catalogue that the app accepts without a valid signature.
- An attachment that runs a program when it is opened from the app.

Out of scope:

- What a member does inside the access its mode grants, "Allow all" included. Text from a web page, a file or
  a message can steer a model, and the permission modes and safety rules are the control for that.
- The services of model providers and messaging platforms.
- A computer or an account that is already compromised.
