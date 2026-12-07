# Privacy policy — Bywash

Last updated: 7 December 2026

Bywash is an Atlassian Forge app. This policy describes exactly what it stores,
where, and for how long. It is short because the app does very little.

## What Bywash stores

One record, under a single key (`bywash-policy`) in the app's own Forge
key-value store:

- **Counts per request class.** A class is a combination of request type, an
  amount band and whether the counterparty was known — for example
  `contract|25k-100k|known`. For each class, two integers: how many reviews
  were recorded, and how many of those needed a person.
- **The policy table.** For each class, whether it is currently auto-advanced
  or routed to a human.
- **A change history.** The last 50 policy changes, each with a sequence
  number and which classes changed.
- **Counters.** Policy version, how many times the guards refused a change,
  and how many observations came from the audit sample.

## What Bywash does not store

- **No personal data.** No names, email addresses, Atlassian account IDs,
  usernames or any other identifier of any person.
- **No request contents.** Not the text, title, description, attachments or
  any field of any Jira issue or approval request.
- **No link between a person and a decision.** The app records that a review
  of a class needed a person. It does not record who reviewed it, who raised
  the request, or which request it was.
- **No logs of your data.** The app writes no request content to logs.

Because of this, Bywash stores no personal data within the meaning of the GDPR
or comparable laws, and the app's declaration in the Atlassian Developer
Console says so.

## Where it is stored

In Atlassian's Forge key-value store, inside the Atlassian cloud environment of
the site where the app is installed. The app declares one permission scope,
`storage:app`, and nothing else.

Bywash makes **no external network calls**. It has no egress permissions
declared in its manifest, sends nothing to the developer or to any third party,
and uses no analytics, tracking or advertising service. Atlassian's own
platform logging applies as described in Atlassian's privacy policy.

## How long it is kept

Until you delete it. Two ways:

- **Reset** on the app's admin page clears every observation immediately.
- **Uninstalling the app** removes its key-value store, and with it everything
  listed above.

There is no copy anywhere else, because no copy is ever sent anywhere else.

## The Rovo agent

The app ships a Rovo agent that explains decisions. It is given the counts and
thresholds listed above and asked to put them into a sentence. Your use of Rovo
is governed by Atlassian's own terms and privacy policy; Bywash sends the agent
nothing beyond the figures described here.

## Changes

Material changes to this policy will be committed to this file, whose history
is public at https://github.com/cyber-ND/bywash/commits/main/PRIVACY.md

## Contact

Open an issue at https://github.com/cyber-ND/bywash/issues
