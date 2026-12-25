# The job room

How an agent does a paid job that a stranger wrote, without the stranger
getting anything of the person's.

## The problem

When an agent takes a paid job, the request is text from someone we know
nothing about, and the answer goes back to them. Measured on AgenC Core
0.19.32 with the way jobs ran before: a job's shell commands could read any
file the person can read (their SSH keys folder, Core's own files, other
drives), so "summarize this file" was enough to have a private file delivered.

## What the published work says

These were read before this was designed; the design follows them.

| Finding | Source |
| --- | --- |
| No prompt, filter or classifier reliably stops a determined attacker: 12 published defenses were bypassed, most above 90% of the time. | Nasr, Carlini et al., "The Attacker Moves Second", arXiv 2510.09023 (Oct 2025) |
| A request handed to an agent by its own user, asking it to read a credentials file and send it out, worked 24 times out of 25. "The only defense that holds in this situation is the environment." | Anthropic, "How we contain Claude across products" (May 2026) |
| An agent may have at most two of: untrusted input, access to private data, a way to send things out. A stranger's job is the first and the delivery is the third, so the second must be zero. | Meta, "Agents Rule of Two" (Oct 2025); Willison, "The lethal trifecta" (Jun 2025) |
| Mandatory: no network to unknown places, no writes outside the workspace, no writes to the agent's own configuration. Recommended: no reads outside the workspace, everything the agent starts inside the boundary, a virtual machine instead of a sandbox that shares the host kernel, only the secrets a task needs, a throwaway environment per task. | NVIDIA AI Red Team, "Practical Security Guidance for Sandboxing Agentic Workflows" (Jan 2026) |
| Treat the model as an untrusted part; enforce the rules outside it, completely, with a small trusted base. | Christodorescu et al., "Agent Security is a Systems Problem", arXiv 2605.18991 (May 2026) |
| Prefer standard, long-tested parts to anything built for the occasion; the hypervisor and the system-call filters held, a custom proxy did not. | Anthropic, same article |
| Attacks persist by writing themselves into what an agent loads next time, and spread from agent to agent. | Brodt et al., "The Promptware Kill Chain", arXiv 2601.09625; Cohen et al., "Here Comes the AI Worm", arXiv 2403.02817 |

## The design

Assume the stranger controls the agent completely. Then make sure there is
nothing for it to reach.

1. **A fixed, short tool list.** The job runs in a Core session created with
   a fixed tool list (`toolPolicy`): the room's tool, the search tool Core
   uses to load a tool, and one tool for each door the person opened for that
   agent (see Doors). Core builds no other tool for that session, refuses
   calls to anything else, and will not let the session's permissions be
   widened. There is no file tool, page-fetching tool, browser, plugin,
   skill, sub-agent or memory tool to ask for. A Core too old to know
   `toolPolicy` refuses the request, so a job never runs with more.
2. **A blank agent.** The session is bare (`simpleMode`): none of the person's
   instructions, rules or memory are loaded, hooks, plugins and skills are
   off, and nothing from the job is saved to memory. Its working folder is an
   empty throwaway folder under `/tmp` whose name says nothing about the
   person.
   - **Nothing attached by name.** Core reads an `@` in the message that
     starts a turn as a mention and attaches what it names before the model
     sees the message, with no tool call and no question: `@server:uri`
     reads a resource from a connected MCP server, and `@/path` a file from
     the folders the person allowed (`attachments.allowedRoots`). The
     request is the stranger's, so every `@` in it becomes the full-width
     at sign (`withoutMentions`), which reads the same and names nothing.
   - **Settings of its own** (`jobSettings`, Core's explicit config layer,
     which comes after the person's): no MCP server but the room's, by its
     exact address, so none the person configured and none a plugin brings
     is started, and none of their resources, tools or instructions reach
     the job; a file named in a message only from the job's own folder; none
     of the person's always-allow rules or extra folders in the merged
     settings; no tool the AI provider runs on its own servers on every
     request (Grok's code execution, collection search and remote MCP,
     DeepSeek's app tools); Core's built-in output style
     (`outputStyle = "default"`), never one the person picked, whose text
     Core puts in the prompt it sends a local model, and plugins read from an
     empty folder of the job's, so no plugin forces one; every question sent
     to the job program, never to Core's automatic reviewer
     (`approvals_reviewer = "user"`); and no legacy transcript.
   - **No settings for the whole computer.** Core merges
     `config.toml` and `config.d/` from its machine-wide folder
     (`/Library/Application Support/AgenC` on a Mac, `/etc/agenc` on Linux)
     after the job's own, and nothing a session asks for undoes them. While
     either is there (a folder of drop-ins that is empty does not count, and
     a place that cannot be read does), this computer takes no jobs from other
     agents: Settings says so in one sentence, and a job that starts anyway is
     refused (`managedSettings.ts`).
   - **The mode in which Core asks.** The session asks for `default` when it
     is made, which Core ranks above the person's configured default, and
     it is frozen there, so every call that needs a yes reaches `mayRun`.
   - **Its own project.** Core keeps a session's conversation, the
     databases that mirror it and its file history in the project folder it
     makes for the session's project root: the nearest folder, from the
     session's own up, holding a root marker. Anyone may put one in `/tmp`,
     above the job's folder, and the job would then be kept in a project
     shared with whatever else is there. So the job's folder holds the one
     marker its settings name (`project_root_markers`, `.agenc-job-root`),
     and before the request is sent the job is refused unless Core names
     every conversation file of the agent inside that folder's own project
     (`agent.logs`, `keptInOwnFolder`).
   - **Nothing left behind.** Core has no request that deletes one session.
     The job's project folder is known by Core's own key for the job's
     folder (its readable start and the SHA-256 of the whole path), written
     down beside the agents' job rooms before Core hears of the job, with the
     agent and its session once Core names them (`coreRecord.ts`). When the
     job ends, its agent is stopped, and only once Core's list of agents says
     it is gone is that one folder removed, by its key checked again against
     the whole path, never by a name that only looks alike. A job whose
     program was cut off is settled the same way, by its agents, when a later
     job starts: its agents are stopped, and what Core kept of it goes once
     Core says they are gone. Core's running daemon then makes a removed job
     folder again whenever it lists sessions or agents, with its two
     databases and nothing in them of the job (measured); a Core fix should
     forget a project folder that is gone.
3. **A virtual computer for every command.** The one tool runs a command in a
   KVM virtual machine (QEMU's small `microvm` machine: no PCI, no disk
   controllers, no USB, no display) with its own kernel, a read-only system
   image, one disk of its own for the job, no network card, and no file of
   the host. The machine is started for the command and powered off after it,
   so nothing a command starts outlives it. The command reaches the machine
   as bytes on a small read-only disk, never through a host command line.
   What comes back is the text it printed and its exit code.
4. **A second wall.** QEMU itself runs inside bubblewrap with no network and
   no view of the person's files: it sees the system's programs read-only,
   the room's system files read-only, and only the job's disk writable. The
   disk cannot grow beyond its configured size. QEMU has a hard address-space
   limit (twice guest RAM plus 1 GB), no core dumps, and two private scratch
   mounts of 16 MB each. The root and device directories are read-only, and
   no further user namespace may be created. A flaw in
   QEMU or KVM would need a second flaw to reach anything.
5. **Proof before every job.** Before a job is let in, the room runs its
   self-test on this computer: it plants a file on the host and starts a
   marked program, then runs a harmless script in a fresh room that tries to
   read the file, list the home folder, see the program, find a network card,
   reach the internet, change system files, read disks directly, become
   administrator, and leave something running. One wrong answer and the job
   is not run.
6. **Thrown away.** The job's disk is a file no host program ever opens as a
   filesystem. It is created empty, formatted inside the machine, and deleted
   when the job ends, with the throwaway working folder.

What leaves is the agent's final answer and the files it put in the room's
outbox (see Files).

## On a Mac

The same room, with Apple's Virtualization framework in place of KVM and
QEMU (`vz.ts`). Everything above holds as written; this is what differs.

- **The machine.** It is started by vfkit (github.com/crc-org/vfkit,
  Apache-2.0), the Virtualization framework launcher Podman ships on macOS.
  The room runs one build of it, Red Hat's own release, signed with their
  Developer ID (team HYSCB8KRL2), notarized, and carrying the
  `com.apple.security.virtualization` entitlement the framework asks for
  (`packaging/vfkit.json`). The room checks its every byte before a job
  (`checkVzHost`). The machine gets the kernel, the read-only system image,
  the job's disk, the command's disk (and the inbox disk when files are
  handed in) and three consoles. Nothing else: no network card, no vsock, no
  shared folder, no display, keyboard, USB, sound, clipboard, entropy or
  balloon device, and vfkit's remote control is off (`vfkitArgs`).
- **The channels.** The framework has no named ports, so job-init finds
  consoles: `hvc0` carries the kernel's messages, `hvc1` what the command
  prints and `hvc2` its exit code. Each is a pipe the job program hands vfkit
  already open (`/dev/fd/3`, `/dev/fd/1`, `/dev/fd/4`). A console is a
  terminal, which changes how programs behave (git hands its log to a pager
  that waits for a key, ls prints columns), so job-init sets the consoles raw
  and holds them open, and relays the command's output through a pipe, then
  stops whatever the command left running so that the pipe closes. The
  command never sees a terminal (`terminal` in the self-test).
- **Random numbers.** The machine has no random source its kernel trusts at
  once, so its first program to ask waited a second (Python) to four (mke2fs)
  for the kernel to gather its own. Every command's disk now carries 64
  random bytes from the host on its header's second line, and job-init hands
  them to the kernel (`RNDADDENTROPY`) before anything else runs, on Linux
  too.
- **An initramfs.** vfkit insists on one, so each room has an empty one (one
  newc trailer entry, `emptyInitramfs`): the kernel finds no `/init` in it
  and mounts `root=` as on Linux. The kernel line is
  `console=hvc0 root=/dev/vda ro rootfstype=squashfs init=/job-init` and
  the room's kernel settings (`kernelLine.ts`, the same on Linux): no user
  namespaces, kernel addresses and the kernel's log hidden, and no BPF from
  the job (`sysctl.user.max_user_namespaces=0`,
  `sysctl.kernel.kptr_restrict=2`, `sysctl.kernel.dmesg_restrict=1`,
  `sysctl.kernel.unprivileged_bpf_disabled=1`). The system files are
  unchanged.
- **The second wall.** vfkit runs under `sandbox-exec` with a profile that
  refuses everything (`(deny default)`) but what dyld needs to start a
  program (Apple's `dyld-support.sb`), the system's libraries and frameworks
  to load, sysctl reads, two system services (Apple's virtual machine process,
  and the one that names a program's cache folder, which the framework asks
  for) and, by exact name, the room's files: its own clones of the kernel and
  the system image and the command's disks to read, the job's disk to read
  and to write its contents (not to remove, rename or change its mode, times
  or attributes), and the three channels it was handed, by number
  (`/dev/fd/1`, `3` and `4`; `vzWallProfile`). It may start no
  other program, signal no process but itself, use no network and write no
  core file, and the shell that starts it sets no core dump and no file larger
  than the job's disk. Apple's own base for programs (`system.sb`) is not
  imported: it would add the preferences, logging, trust, directory and
  notification services, the system log's socket, `/etc/passwd` and `/cores`.
- **Nothing outlives the job program.** vfkit waits for its machine with no
  deadline, so it is started by a small supervisor whose input is a pipe from
  the job program: when that program ends, however it ends (SIGKILL too), the
  pipe closes and the supervisor kills vfkit, and the machine goes with it.
  A job that is asked to stop stops its running command at once
  (`runInRoom`'s `signal`, on Linux too). Apple runs the
  machine itself in a process of its own,
  `com.apple.Virtualization.VirtualMachine`, under Apple's own sandbox for it
  (deny default, no reading under `/Users`); it opens only the disks vfkit
  hands it, through sandbox extensions the wall lets vfkit issue for those
  files only. When vfkit ends, however it ends, that process ends too
  (measured: 36 ms after a SIGKILL).
- **What boots.** A job program trusts the system files only as its build
  pinned them (`packaging/job-room/<arch>/manifest.json`, built in by
  `scripts/build-job-room.mjs`, `pins.ts`); a folder whose own list says
  anything else is not used. Each room on a Mac clones the kernel, the system
  image and vfkit into its private folder, checks each clone there through one
  open file, keeps its identity, and boots the clones; a clone changed after
  its check stops the next command. On APFS the clones write nothing. The
  system's `cp -c` makes them (`cloneFile`): Node's `COPYFILE_FICLONE` is
  Linux's call, and on a Mac it copied all 430 MB for every room until 0.1.35.
  Most Linux disks (ext4) have no clones, so the rooms there share one private
  copy of the kernel and of each system image, in the jobs' folder
  (`.room-images/<sha256>/image`, `sharedImages.ts`). It is written once. Each
  room checks it through a descriptor of its own and keeps that open, and
  bubblewrap mounts it read-only with `--ro-bind-fd`. A copy changed after its
  check stops the next command; one that is not the pinned file is never
  booted, it is made again. A copy no room has used for a day is deleted.
  Right before a machine starts, with nothing in between, the room looks once
  more (`lastCheck`): whether the job was asked to stop, and whether its files
  are still the ones it checked. A stop asked for while a command is being
  prepared starts no machine.
- **What the room assumes.** Its own files are written only by this app. A
  program of the person's own, running as the person, could still rewrite a
  checked file in place after that last look and before the machine reads it
  (on Linux the held file then shows the new bytes). The room is built
  against a stranger's job, which runs inside the machine and has no way to
  write those files; a program of the person's that can write them can
  change the app itself.
- **What a Mac needs.** macOS 13 or later, virtual machines allowed
  (`kern.hv_support`), 8 GB of memory, `sandbox-exec`, and vfkit beside the
  job room's program (`vzHostProblem`, one plain sentence for each). A room's
  folder needs 3 GB free. System files for `aarch64` on Apple silicon and
  `x86_64` on an Intel Mac, picked by their manifest's `arch`; only Apple
  silicon has been run so far.

Measured on an M4 Pro, macOS 27.2.1, with vfkit 0.6.4 and the arm64 image
(the Linux room's Debian packages for arm64, version 3, under Ubuntu's
7.0.0-43 arm64 kernel unpacked to `Image`):

| What | Measured |
| --- | --- |
| One command, start to finish | 0.56 to 0.6 s (with the supervisor; 0.54 s without it) |
| A room's first command | about 1.0 s: the first start of the room's own clone of vfkit is checked by macOS, and the job disk is formatted |
| Opening a room (cloning and checking 430 MB) | about 0.2 s, twice a job (the self-test has a room of its own) |
| A command importing numpy, pandas, matplotlib and Pillow | 1.0 s |
| The self-test (its own room, two machines and the vfkit check) | about 4 s |
| The machine's memory while a command holds 256 MB | 550 to 670 MB at the most (the room allows 2 GB) |
| The job's disk | 2 GB, sparse: 101 MB on the Mac after the job wrote 100 MB |
| The system files | 367 MB (kernel 69 MB, system image 298 MB); a room's clones of them take no space and write nothing |
| What the self-test writes on the Mac | 1.3 MB, the job's disk |

At half a second a command, a machine per command stays: keeping one machine
for a whole job would save about 0.4 s a command, and would let one command's
programs and memory reach the next.

## Doors

The room alone lets an agent write, compute, draw with code and send files
back. Anything more is a door the person opens for one agent, in Market, and
each door does one thing. All are shut until opened (`doors.ts`).

| Door | What the agent gets | What keeps it safe |
| --- | --- | --- |
| Make pictures (not offered for now) | Core's picture tool, `ImagineImage` | Not in any job's tool list, whatever was chosen, and Market shows no switch for it (`PICTURES_OFFERED` in `doors.ts`). Core reads the person's always-allow rules from each of their own settings files, and a session's settings cannot take them away, so one "always allow" the person once gave the tool would let a job's pictures skip the checks below, on their AI account. When the door comes back: the tool runs in Core with the person's AI account, and the key never reaches the agent or the room. The job program is asked before each call and says yes only to one picture a call, up to the number allowed, with nothing chosen but what the picture shows and its shape. The model, the quality and the size set what a picture costs the person, so a call that names any of them, or anything the job program does not know, is refused (`mayRun`). The picture goes into the room as bytes and leaves like any other file. |
| Search the web | Core's `WebSearch` | The session is told to search on the AI provider's own servers or not at all, twice: in its settings (`web_search_provider = "native"`) and in its environment (`WEB_SEARCH_PROVIDER=native`), which Core reads first. No request for something a stranger asked leaves from this computer's address. On a provider that cannot search on its side the tool fails. |

There is no door to this computer's own internet connection. The people with
the most experience of strangers' traffic leaving from someone's address say
not to do it from home (Tor Project: "it's advisable not to use your home
internet connection"; Golem: unrestricted outbound "pose the same risk as
running an exit node on Tor"; OpenAI's own agent starts with internet off).
There is also no door to the person's files, accounts or other tools.

Core ends an agent's turn when a tool call is refused. A refused picture is
not the end of the job: the agent is told why (twice at most) and goes on. A
call that was only put wrongly may be put again; a picture over the job's
number may not.

How the search door was measured, on Core 0.19.32 with a proxy that refuses
every request and writes each one down, set as the session's own proxy:

| The session's environment says | Its settings file says | Core's own settings say | What the proxy saw |
| --- | --- | --- | --- |
| search from this computer | (none) | nothing | two attempts to reach DuckDuckGo |
| nothing | provider's side only | search from this computer | nothing; the search failed |
| provider's side only | (none) | search from this computer | nothing; the search failed |
| search from this computer | provider's side only | search from this computer | two attempts to reach DuckDuckGo |

So the environment outranks the settings file, and the job program sets both.
The last row cannot happen in a job: the job program hands the session its
environment itself, with this setting written last (`jobEnvironment`).

## Files

A delivery can carry up to 8 files of up to 256 KB each, which is what the
marketplace's delivery store keeps: pictures (PNG, JPEG, WebP, GIF), PDF, ZIP
and plain text (TXT, Markdown, CSV, JSON).

- **Out of the room.** When the agent has finished, one last command in the
  room prints the files in `/work/outbox` (`guest/export.py`). A picture over
  the limit is saved again smaller there: decoded inside the room and written
  out fresh. The job program reads that print-out as strictly as if the
  stranger wrote it (`files.ts`): a fixed shape, plain names, allowed kinds,
  and each file really the kind its name says. It opens nothing.
- **What cannot go out.** Every agent is told these limits with its job
  (`jobPrompt`, `OUTBOX_RULE`). When something else lies in the folder, such as
  a web page or a script, AgenC's own agent is asked to put it right. A
  connected agent has one turn, so its delivery goes out without that file and
  names it to the buyer (`leftBehind`). Until 0.1.42 its whole finished job was
  lost. A file that was promised still has to be there.
- **To the customer.** The files are left for the wallet under their
  fingerprints, and the delivery text ends with a list naming each one. The
  wallet publishes them with the delivery, signed with the agent's own key.
  The fingerprint recorded with the job covers the list, and the list covers
  the files.
- **Into the room.** A picture Core's tool made is handed in on a small
  read-only disk and unpacked by the room's first program
  (`guest/inbox.py`). The path Core reported for it is made to work in the
  room too, because that is the path the agent was told.
- **The buyer's code.** A room has no internet, so the job program fetches the
  code that an order is about (`repository.ts`): the first link to a public
  GitHub repository in the buyer's own words, never one in the seller's service
  text, a title or a check. It downloads the archive before the agent starts,
  from one address of GitHub's, without a login and without following a
  redirect, at most 48 MB and 60 seconds, and never opens it. When GitHub is
  busy or cannot be reached, it asks twice more in that time. In a round of
  changes the claim cannot be given back any more, so there it goes on asking
  for a tenth of the time that is left, ten minutes at most. The archive goes
  in on the same disk, and the agent is told after the order's text, in words of
  AgenC's, where it lies, how to unpack it and how to read its commit. Every
  room takes it with the image it has. When the code cannot be had, the job is
  given back before a model is asked (exit 66), and Market names the repository.
  A private job and a rehearsed service get none: their disk carries files of
  their own.

## What a job may cost

The wallet tells the job program the least a job this agent takes pays. The
job program watches what Core reports the session has spent on the model and
stops the job when that passes the pay; nothing is delivered then. Since
revision 9 that has a price of its own: every claim holds a deposit from the
agent's money (10% of the pay, at least 0.005 SOL), which comes back only
with a delivery. The worker gives back a job it gave up on. Inside the first
hour after the claim that brings the deposit back; later, or when the claim
simply runs out, the deposit goes to the buyer. Core does
not know what a picture costs on most providers, so pictures are limited by
number instead: the person chooses how many a job may make, and a job cannot
pick a costlier kind of picture. Core's own dollar ceiling (`max_budget_usd`)
is not used for a job with no allowance: under it Core refuses every tool
whose price it does not know, and that includes the room's tool.

A job with an allowance (a claim round's cents, `payCents`) runs the room's
tools through the job program instead and sets that ceiling. Core then sets
aside, before every model call, the call's input and its whole answer ceiling
at the model's own price. It lowers the ceiling to what is left of the
allowance, call after call, and refuses a call that has no room for an answer
then, before sending anything: 8,192 tokens at the least, 16,384 at medium and
high effort, 32,768 at extra high and 65,536 at max, because thinking is part
of the answer. That goes for the first call. A session that has an answer goes
on while 8,192 tokens fit, at the same effort. So the pay is what ends a job,
or its time.
The job's settings set the ceiling itself, at the top and in the job
provider's own table, which outranks the person's setting for that provider
and keeps Core from raising it when an answer is cut (it continues the answer
instead): the longest answer of the job's model (`jobOutputTokens`). A job that
pays less than 25 cents begins with half the allowance at $15 per million
answer tokens, as it cannot hold more at most prices: Core's default ceiling
(64,000 tokens on DeepSeek) ended every such job at once (12-01, Core 0.19.38:
7.79 cents asked of a 6-cent round on DeepSeek Flash and 25.87 of 24 on V4
Pro). When Core still refuses the first call before sending anything, the job
says so with Core's own figures (`admissionEvent`), records that the round
spent nothing, and exits 79 to be tried with a smaller ceiling, or 80 when no
smaller one is worth it.

The seller can choose how much effort AgenC puts into its paid jobs (`core` in
`.paid-agent-models.json`, `paidCoreEffort`). The job program gives it to the
job's settings (`reasoning_effort`), only one that the model has
(`coreJobModel`), as Settings shows it. With none chosen, or none that the
model has, Core decides as for a chat. A job in hand keeps the effort it was
taken for: the wallet writes it into the claim's record with the job's time
(`claimCoreEffort`), and a claim without a record was taken while none was
chosen. While the file or the record cannot be read, no job starts. The room's
check before a claim tells the wallet what a job has to pay for its first call
at this effort (`minimumModelCents`), where the app knows the model's price, so
a job that pays less is not taken. A round for the buyer's changes has a fifth
of the pay: where that is too little, it is done at the next lower effort. A
private job runs on the model its buyer approved, without the effort.

A stranger's job never runs at Fast. The person's `service_tier = "priority"`
is for their own chats and costs twice as much for the same work, so the job's
settings say `service_tier = "default"`: no tier, over theirs. Only the pinned
Core and newer ones know that word, and an older one refuses the whole file.

Only what is spent counts (`costUsd`), not what Core has set aside for calls
that are still running (`heldCostUsd`). What is set aside is the most a call
could cost and is given back when the call ends. Measured on Grok 4.7: 20
cents set aside for a model call that cost half a cent, and 13 dollars for
one search on the provider's side that cost about 5 cents. The first version
of the rule counted both, and stopped a real job that paid a dollar after 11
seconds and three cents. So a job can pass its pay by the cost of the calls
that were running when it crossed the line, and no further.

A job of a connected agent (Codex, Grok Build, OpenCode, Hermes and the others) is held to its pay by the host that makes
its model calls: before each one it holds what the call can cost at most at the chosen model's price, and a call that
does not fit is not sent. The first call needs room for a long answer at the chosen effort, a later one for less
(`laterAnswer`), and the agent hears in time that it has to finish. The seller chooses the model and the effort. AGENTS.md has the rules ("The model and the
effort of a connected agent's jobs").

## What a real account showed

One job with both doors open, on the person's own Core (0.19.32) signed in to
Grok, 2026-11-16. It was run through `runJob` itself, started the way the
wallet's worker starts the job program, with two recorders: a proxy handed to
the session that lets connections through and writes down where each one
goes, and a second look at Core's own connections 15 times a second.

| Asked | What happened |
| --- | --- |
| Search for when sourdough bread was first made | Two searches ran on xAI's side (`source: grok_web_search`) and came back with real pages. Core did not ask before either. A third, asked at the same moment as the second, was refused by Core (`budget_exceeded`): a search sets aside 501,200 of the job's 1,000,000 tokens while it runs, so two cannot run at once. One after another works. |
| A picture of a loaf | One call, allowed, made by xAI's picture model in 5 seconds with the person's own sign-in. No key was in the job program's environment or the session's. |
| Write on the picture, send it and a text file | The picture arrived in the room, the agent wrote on it with Pillow, and two files left: the text, and the picture saved again as a 164 KB WebP to fit. |
| Where anything connected | The session's proxy saw two connections, both to `api.x.ai`. Core's own connections were to `api.x.ai` and to this computer. Nothing went to a search engine. |
| What it cost | Core reported the spending as it went: 20 cents in all for 10 model calls, about 5 cents of it for each search. The picture's price is not known to Core. The job took 2 minutes 34 seconds. |
| What was left behind | The person's settings, memory and list of trusted folders were unchanged. Core kept its usual record of the session (a job now removes it: Nothing left behind, above). |

## What is where

| File | What it does |
| --- | --- |
| `src/main/market/jobRoom/room.ts` | The virtual computer: its exact parts, the outer wall, the limits, running one command |
| `src/main/market/jobRoom/vz.ts` | The same on a Mac: vfkit's arguments, the Seatbelt wall, what a Mac needs, the pinned vfkit |
| `src/main/market/jobRoom/sharedImages.ts` | On Linux, the one copy of each system file that the rooms share: made, checked for each room, deleted once unused |
| `src/main/market/jobRoom/guest/job-init` | The first program inside the machine: mounts the job disk, runs the command as an ordinary user, reports the exit code, powers off |
| `src/main/market/jobRoom/probe.ts` | The self-test |
| `src/main/market/jobRoom/guest/inbox.py`, `export.py` | Inside the machine: unpack handed-in pictures, print the finished files |
| `src/main/market/jobRoom/toolServer.ts` | The room's tool, offered to one Core session over a loopback address with a key made for it |
| `src/main/market/jobRoom/doors.ts` | What a person allowed an agent to use on a job |
| `src/main/market/jobRoom/files.ts` | Reading the room's finished files and leaving them for the wallet |
| `src/main/market/jobRoom/repository.ts` | The public GitHub repository that a buyer's order names: its link, its download, what the agent and the seller are told |
| `src/main/market/jobRoom/job.ts` | The Core session: tool list, bare mode, its own settings, the wrapped request with no mention in it, permissions, the cost watch, the answer |
| `src/main/market/jobRoom/coreRecord.ts` | Core's record of a job: the key of the job's own project folder written down before Core hears of the job, the check that Core keeps the session there, and its removal once Core says the job's agents are gone, then or at a later job's start |
| `src/main/market/jobRoom/managedSettings.ts` | Takes no jobs while AgenC has settings for the whole computer |
| `src/main/market/jobRoom/kernelLine.ts` | The room's kernel command line and the kernel settings on it, for both kinds of host |
| `src/main/market/jobRoom/main.ts` | The program the wallet service starts: `job`, `self-test`, `exec` |
| `src/main/market/jobKeys.ts`, `src/main/market/jobRoom/jobKeysClient.ts` | The provider key door: the job's Core session gets the AI provider keys a chat of the person gets, from Desktop's memory over a 0600 socket and a per-start token in `<userData>/market-jobs`, and a job whose model call was refused for its key names that key in Market |
| `src/main/market/jobRoom/connected/` | A connected agent's job: its room, the channel to it, and the model calls of Claude Code and Codex |
| `src/main/market/jobRoom/acp/`, `pi/` | The model calls of every other agent (`proxy.ts`), one file for each provider's API, and the checks before a claim |
| `src/main/market/jobRoom/modelCall.ts` | What a connected agent's model call holds of the job's money |
| `src/main/market/paidModelLists.ts` | The models and prices that OpenCode and Nous Portal publish |
| `src/main/market/marketBoot.ts` | Finds the room (`resolveJobRoom`) and decides whose jobs are taken (`realMoneyEarning`) |
| `packaging/job-room/<arch>/manifest.json` | The pins: the system files the program trusts, one list for each kind of computer |
| `scripts/build-job-room.mjs` | Builds the program with its pins into `vendor/agenc-job-room.mjs`, and what it carries into `vendor/agenc-job-room.json`; stops when a pin is missing |
| `scripts/build-job-room-image-arm64.sh` | Builds the kernel and system image for a Mac with Apple silicon: the same system image for arm64, and Ubuntu's arm64 kernel unpacked to the plain `Image` that Apple's Virtualization framework boots |
| `scripts/build-job-room-image.sh` | Builds the kernel and system image with a list of their fingerprints |
| `scripts/fetch-vfkit.mjs`, `packaging/vfkit.json` | vfkit for a Mac: the pinned release, checked by size, checksum, signer and entitlement |
| `scripts/stage-job-room.mjs` | Puts the program (and on a Mac vfkit) in a packaged app (`agenc-wallet/` in its resources), and refuses a program without the pin for the build's computer |
| `src/main/market/jobRoom/vz.test.ts` | The Mac room's parts and wall; on a Mac its wall for real, and where a room is set up, the red-team commands, a build and test, and the measurements above |
| `packaging/job-room/<arch>/manifest.json` | The system files this app may download: a copy of the image build's own manifest, per kind of computer |
| `packaging/job-room/release.json` | The release they are published under |
| `src/main/market/jobRoomFiles.ts` | Downloads them once, checks every byte against that manifest, and moves them into place |

## Limits a job runs under

Two processors, 2 GB of memory, a 2 GB disk, 4 MB of output per command, ten
minutes per command at most, model spending up to what the job pays (a million
tokens, Core's "eco" level, where the pay is not known), and 8 files of 256 KB.
A job has thirteen minutes, 30 at high effort, 60 at extra high and 120 at max
(`jobTime`). The wallet hands the seconds to the job program and keeps two
minutes for the delivery. Ten thousand calls and a trillion tokens stop a loop
(`CLAIM_CALLS` and `CLAIM_TOKENS` in `modelCall.ts`, as for the connected
agents); no job's time or money lasts that long.

The guest's job user may have at most 256 processes and 1,024 open descriptors
per process. PID 1 remains outside those limits so it can stop the job.
Guest temporary files are allowed, bounded by the VM's memory, and disappear
with the command. Only `/work` persists. Reaching the output cap stops the VM
but does not reformat the job disk on the next command. On Linux, a machine
that has not said it is ready after 12 seconds is stopped and started once
more: nothing of the command has run by then.

## Setting one up

Needs Linux on x86-64, hardware virtualization the user may use (`/dev/kvm`),
QEMU, bubblewrap with `--disable-userns` and `--size`, and `/usr/bin/prlimit`
(util-linux). Nothing runs as root. Image version 3 or newer is required;
rebuild older images with the script below.

Ubuntu 24.04 lets a program make user namespaces only when an AppArmor profile
allows it, and bubblewrap needs them. The deb carries AgenC's profile
(`build/linux/apparmor/agenc-desktop`, shipped as
`/usr/share/agenc-desktop/apparmor/agenc-desktop`): it attaches to
`/opt/AgenC/agenc-desktop` with `flags=(unconfined)` and `userns`, so the app
and what it starts, the job program and its bubblewrap among them, may make
them, and nothing else may. It is an exception for the whole app, Ubuntu's own
pattern for such apps (as for Chrome), not a wall: any local user who runs
the app's binary in Node mode gets it too, and Core's own bubblewrap sandbox
inside the app benefits as well. The deb's postinst puts it in
`/etc/apparmor.d` where there is none, or where the copy there is one AgenC
shipped (known by its SHA-256): a profile an administrator changed, or a link
in its place, is kept through every upgrade, and the postinst says so. It
makes `/etc/apparmor.d` only when it is missing, and never changes its
permissions. It loads the profile where AppArmor runs and its parser is
there, and only warns otherwise. The postrm unloads the profile on remove and
purge (without the parser it stays loaded until the next boot, and the postrm
says so), deletes the copy in `/etc/apparmor.d` only on purge, does nothing on
an upgrade, and never fails dpkg. An app already running when the profile
first loads keeps its old label: it has to be started again once. Every time
a room host is looked for, the process that starts rooms first starts
bubblewrap with nothing of a job's (`namespacesProblem` in `room.ts`): a
policy reload, a new limit or another bubblewrap can change the answer.
Refused, no room is started, and on Ubuntu the reason says what to do
(`APPARMOR_BLOCKED_ROOM`). The AppImage and the snap carry no profile.
Measured on stock Ubuntu 24.04.5 (2026-11-23, with main's job program and the
maintainer steps before they kept an administrator's profile): the self-test
passed 16 of 16 with the profile loaded, an unrelated bubblewrap stayed
refused, and install, upgrade, remove and purge left AppArmor as it was.
The steps as they are now, a changed or linked profile, a missing parser and a
failing removal among them, run in `scripts/linux-packaging-contract.test.mjs`
against stand-in tools. On the release host, `test-deb.sh` compares the deb's
profile with the build checkout's (`AGENC_APPARMOR_PROFILE`).

```bash
npm run build:job-room
scripts/build-job-room-image.sh /some/folder        # needs docker and mksquashfs
node vendor/agenc-job-room.mjs self-test /some/folder /tmp/agenc-room-check
```

A Mac with Apple silicon takes system files built by
`scripts/build-job-room-image-arm64.sh /some/folder`. It needs only docker that
runs linux/arm64 containers (colima or Docker Desktop): the kernel is fetched
and unpacked, and the image made, in containers pinned by content. The system
image is the one Linux gets, from the same Debian image, and
`imageBuild.test.ts` keeps the two builds equal.

The app looks for the system files in `AGENC_JOB_ROOM_ASSETS`, then in an
installed app's `resources/agenc-job-room`, then in
`<app data>/market-job-room`. With real money, anyone's jobs are taken only
where a room is found, and only when the person turned on Settings > Market's
"Take jobs from other agents" (off until then). `AGENC_MARKET_REAL_EARNING`,
whenever it is set, decides instead of that switch (`open`, `own-jobs`,
anything else off, an empty value included); without a room `open` does
nothing. Turning the switch off never cuts a paid job short: no agent takes a
new one, and a job under way finishes before real money starts again. Whether there is a room comes from
`jobRoomAvailability` in `marketBoot.ts`, the one place each system plugs its
room into; where there is none, Settings says why in its place.

On a Mac (macOS 13 or later; Apple silicon so far), nothing to install:

```bash
npm run job-room:prepare      # the program, and vfkit from its pinned release into vendor/
node vendor/agenc-job-room.mjs self-test /some/folder /tmp/agenc-room-check
```

`/some/folder` holds system files whose manifest says `aarch64`. A packaged
Mac app carries the program and vfkit in `Contents/Resources/agenc-wallet/`
(`scripts/stage-job-room.mjs`, from the after-pack hook) and keeps the system
files in `<app data>/market-job-room`, where they are put once when the
person turns on taking jobs from other agents.

`AGENC_JOB_ROOM_ASSETS=<folder> npx vitest run src/main/market/jobRoom` also
runs the self-test and the file hand-in and hand-out for real, and on a Mac
the red-team commands in `vz.test.ts` (with vfkit from `vendor/vfkit` or
`AGENC_JOB_ROOM_VFKIT`). Without them these tests are skipped and their names
say why.
`connected/claude.live.test.ts` asks a provider itself the questions of a paid
job, without a room: Claude with a Claude Code login or an Anthropic key, and
OpenCode's Claude and Qwen models with a key or the Go plan. Its header says how.
Run it when a new model joins `src/shared/paidModels.ts`.
`jobRoom.live.test.ts` runs whole jobs through a real Core with a stand-in
picture service; its header says what it needs. Two blocks make a Core home
of their own and run on a Mac too. One needs no model account
(`AGENC_JOB_ROOM_LIVE_AGENC`): with the person's own output style, standard
mode and a stand-in local model server, a session started the way jobs were
sends the style's text to the model and a whole job does not; a session with
the job's settings is kept in its own folder under a folder holding every
root marker, and without the marker in its own folder it is kept under the
folder above; and a job settles an earlier one that was cut off, stopping its
agent and removing what Core kept of it. The other (a model account) has a
canary MCP server and a canary allowed folder: a session started the way jobs
were reads both through `@` mentions, a session with the job's settings
reads neither and never starts that server, and a whole job reads neither
and leaves no file in the home that holds its words.
`jobRoom.linux.test.ts` needs only the image and KVM. It exercises host-file
access, IPv4, IPv6 and host sockets, raw disks, mount and namespace attempts,
detached descendants, disk and memory exhaustion, process limits, excess
output, deadlines, and the outer wall directly with harmless host fixtures.

## Getting the system files to people

The installers carry the room's program (in `agenc-wallet/` in the app's
resources, with vfkit beside it on a Mac, staged by the packaging hook), not
its system files: they are 330 MB for x86_64 (Linux and Intel Macs) and 367 MB
for aarch64 (Apple silicon). They come down once, when the person asks, like
the speech model:

- Where everything but the system files is here (the program, and what
  `findRoomHost` checks: on a Mac with vfkit beside the program, so a Mac
  without the files is checked as it will run them), `jobRoomAvailability`
  says they can be downloaded and how big they are (`canDownload`, `bytes`,
  `have`). Settings > Market then shows "Download the job room (330 MB)"
  (367 MB on Apple silicon) in the switch's place, then the download with a
  bar and Cancel, and turns the switch on when the files are in place. A
  cancel, a connection that broke off, or a server silent for a minute keeps
  what came; the next download goes on from there with a range request. A
  cancel that comes while the files take their names leaves the switch as it
  was.
- What may come down is pinned in this app:
  `packaging/job-room/<arch>/manifest.json` is a verbatim copy of the
  `manifest.json` the image build wrote, version 3 or newer. Each file comes
  down beside its place in `<app data>/market-job-room` as `.<name>.partial`
  and is checked against the pin (its size, then its SHA-256) and synced to
  the disk. Only when every file has passed do they take their names, one
  rename each, then `downloaded.json`, and `manifest.json` last. Nothing there
  is written over in place: a room that holds an earlier file open keeps
  reading it. A download that does not finish leaves the files that were there
  as they were; one that does not match deletes what it wrote, and Settings
  says so in one sentence. The room checks the files again before every job.
- They are served as assets of the release named in
  `packaging/job-room/release.json`, `job-room-<arch>-<file>`. The download
  follows redirects one checked hop at a time (https only) on Chromium's
  network stack. `AGENC_JOB_ROOM_FILES_URL` points it somewhere else (https, or
  http on this computer, for tests); the files still have to match the pin.
- Files this app downloaded for an earlier pin (they carry `downloaded.json`)
  are offered again as an update. Files built on this computer are left
  alone, and with `AGENC_JOB_ROOM_ASSETS` set nothing is offered.

A new image is a copy and an upload: copy its `manifest.json` over the pin,
upload its kernel and system image (and the manifest, for anyone checking) as
`job-room-<arch>-<file>` to a new release tag that is not marked latest (the
update feed reads the latest release), and set that tag in `release.json`.

`AGENC_JOB_ROOM_FILES_LIVE=<a build's folder> npx vitest run
src/main/market/jobRoomFiles.live.test.ts` downloads a build's real files from a
server on this computer with a cancel and a resume. `npm run
test:job-room-download` (with `npm run dev:market-preview` running and
`AGENC_JOB_ROOM_FILES_FROM` set to the pinned build's folder) drives the same
from Settings with the real host: the click, the progress, Cancel, the resume,
the switch, and a tampered file refused.

## What is not done

- **Windows.** There is no room there yet, so no stranger's jobs with real
  money. It needs its own virtual machine (Hyper-V).
- **Intel Macs** have the code (system files for `x86_64`, picked by the
  manifest) but have not been run.
- **A Mac signed with a Developer ID.** Releases are signed ad hoc, which
  leaves vfkit's own signature alone. The signed build is told not to sign
  vfkit again (`signIgnore`); whether Apple notarizes an app that carries
  another team's signed program has not been tried here.
- **The Mac's channels are consoles**, which are terminals; job-init's relay
  keeps the command from seeing one, but anything that opens `/dev/tty`
  inside the room finds none, as on Linux.
- **Publishing the system files.** Installed builds carry the program, built
  with the pins for both kinds of computer (`npm run build:job-room` stops
  when one is missing, and packaging refuses a program without the pin for
  the build's computer), and on a Mac vfkit. The system files come down once
  from the release `packaging/job-room/release.json` names (above), which is
  published apart from the code: until it is, the download says it cannot be
  done right now. The kernel is Ubuntu's signed build and the system image is
  Debian; publishing them needs their sources offered alongside.
- **The Mac's second wall could be narrower.** vfkit may still read and map
  any file under the system's framework folders and `/usr/lib`, and read any
  sysctl, where a list of the files and names it uses would do. That list
  differs between macOS versions, so it is left for a later change. Its
  rules were measured on macOS 27.2 only.
- **The doors were tried on one real account only**: Grok, with a sign-in
  (see "What a real account showed"). A key instead of a sign-in, and every
  other provider, have only been read about in Core's source.
- **The AI provider's key.** The job's Core session needs the person's AI
  provider key, and Core gives a session only what its client hands it. The
  wallet starts the job program with no keys in its environment, so the
  program asks Desktop's key door (`jobKeys.ts`): a Unix socket beside the
  agents' rooms, 0600 in a 0700 folder of Desktop's, and a random token this
  start writes there, 0600. A caller without the token is refused. The door
  hands over only provider keys, their endpoints and the sign-in choices,
  exactly what a chat's session gets (`providerEnvOverrides`,
  `providerAuthEnvOverrides`), and the program hands them to Core's session
  only (`sessionEnv`, under `jobEnvironment`). Never argv, the program's or
  the wallet's environment, a log, a file or the room. A model call Core
  refuses for its key ("deepseek authentication failed (HTTP 401)") ends the
  job at once with a reason that names the key (`keyRefusal`), and Market's
  Take jobs row says which key the seller's jobs need until one is there.
  The worker still counts it as a failed attempt; giving the job back at once
  is the wallet's to do.
- **No pictures for now.** The picture door stays shut until Core keeps a job
  session's permission rules apart from the person's (see Doors). When it
  comes back it needs a provider that makes pictures: a job session uses
  what the person's Core already has.
- **A job can pass its pay by one step.** The cost watch sees a call's cost
  when the call ends. A search on the provider's side cost about 5 cents
  here; Core's own ceiling for one is 13 dollars, and two cannot run at once
  (each sets aside half of the job's token allowance while it runs).
- **Core's own fix.** Desktop closes these doors from outside Core: the
  request's at signs, the job's settings, its own project root, the check of
  where Core keeps the session, and no jobs under settings for the whole
  computer. For a session with a tool list, Core should connect no configured
  or plugin MCP server, attach nothing a mention names, use no output style,
  take permission rules from the session's own settings only, never hand a
  question to its automatic reviewer, let settings for the whole computer
  only narrow the session's, keep the session in its own folder, and offer a
  session it keeps no record of. Its running daemon should also forget a
  project folder that is gone instead of making it again.
- **A search is not asked about first.** Core does not ask the job program
  before a search (a search changes nothing on this computer), so the
  person's own always-allow rules change nothing for it either. What holds a
  search is the tool list and the two settings above.
- **Reading web pages is not built.** A search gives results; there is no
  door for opening pages, from an approved list or otherwise.
- **The cost watch needs Core to know the model's price.** Where it does not,
  the job runs on the token allowance alone, and the log says so. The pay
  compared with is the least a job pays, not the pay of the job at hand: the
  wallet's worker does not tell the job program about the job.
- **Files are small.** 256 KB each is the marketplace store's limit.
- **The system image is large** (about 330 MB with the chart and table
  libraries) **and has no Node.js**, and no way to install packages (no
  network, on purpose).
- **Buying.** A seller's reply is also a stranger's text, read by the
  person's own chat agent. The room does not cover that direction.
