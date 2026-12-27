# Security

## Report a vulnerability

Please use <https://astwerk.app/support> and do not open a public issue. Say which version and which system you use, how to reproduce the problem, and what somebody could do with it. Leave out private project data.

Only the newest version gets fixes.

## What Astwerk has to guarantee

- The desktop app opens no port. Started from the command line, Astwerk listens on 127.0.0.1 only and refuses requests from other hosts and origins.
- An AI app sees and changes only what you allowed it to. Astwerk looks the permission up with every call, and withdrawing it takes effect with the next one.
- Text from files, web pages, imports and AI apps never runs as code, and an imported project brings no permissions along.
- Attached files are read in a separate process that can neither write files nor start programs.
- Web previews reach public addresses only, never this computer or its network.
- An update is installed only if its signature belongs to a key inside the app and the package matches it.

If you find a way around one of these, please report it.

## What it does not protect against

Other programs that run under your account can read the data folder. Astwerk does not encrypt it.
