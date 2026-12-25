/** What is needed rarely: a new passphrase, an own Solana connection, a wallet back from its backup, the end of the bot's work. */
import { connectionFromInput, connectionHost } from "../../../market/marketConnection.js";
import { Interrupted, type Body } from "./pages.js";
import { newPassphrase } from "./passphrase.js";
import { stopForGood } from "./retire.js";
import { ownerSecret } from "./secret.js";
import { chooseBackup, make } from "./setup.js";
import { LostAnswer } from "./talk.js";
import { letters } from "./text.js";
import { PAGE_IDLE_MS, why, withPassphrase, wrongPassphrase, type App } from "./yes.js";

export async function more(app: App): Promise<"back" | "leave"> {
  const { ui } = app;
  for (;;) {
    const pick = await ui.choose<"passphrase" | "connection" | "restore" | "retire" | "back">({
      title: "More", body: ["These are needed rarely. Each one asks for your passphrase."], idleMs: PAGE_IDLE_MS,
      options: [
        { key: "1", label: "Choose a new passphrase", value: "passphrase" },
        { key: "2", label: "Use an own Solana connection", value: "connection" },
        { key: "3", label: "Bring back a wallet from its backup", value: "restore" },
        { key: "4", label: "Stop working for good", value: "retire" },
        { key: "b", label: "Back", value: "back" },
      ],
      preselected: 4,
    });
    if (pick === "back") return "back";
    if (pick === "passphrase") await changePassphrase(app);
    else if (pick === "connection") await connection(app);
    else if (pick === "retire") await stopForGood(app);
    else if (await replaceWallet(app)) return "back";
  }
}

const done = (app: App, title: string, body: Body): Promise<void> => app.ui.read({ title, body, idleMs: null });

/** Whether this secret opens the wallet now. It reads something harmless with it. */
async function opens(app: App, secret: string): Promise<boolean> {
  try {
    await app.talk.ask("owner.run", { secret, method: "overview", params: { localOnly: true } });
    return true;
  } catch (error) {
    if (wrongPassphrase(error)) return false;
    throw error;
  }
}

/** The new one twice, then the old one. The backup's code stays as it is: it never depended on the passphrase. */
async function changePassphrase(app: App): Promise<void> {
  const { ui, talk } = app;
  const next = await newPassphrase(ui, PAGE_IDLE_MS);
  if (next === null) return;
  try {
    const changed = await withPassphrase(app, {
      title: "Your passphrase until now",
      body: ["Type the passphrase you used until now. After that only the new one counts."],
      sending: "Changing the lock of your wallet.",
    }, async (secret) => {
      const { salt } = await talk.ask("owner.state", {});
      const wanted = await ownerSecret(next, salt);
      try {
        const text = wanted.toString("base64");
        await talk.order("owner.change", { secret, next: text }).catch((error: unknown) => {
          // The wallet has exactly one lock at any moment. Which one it has now is tried out below.
          if (!(error instanceof LostAnswer)) throw error;
        });
        return await opens(app, text);
      } finally {
        wanted.fill(0);
      }
    });
    if (changed === null) return;
    await done(app, changed ? "Your new passphrase counts" : "The passphrase was not changed", changed
      ? [{ text: "The wallet was opened with it just now. The old one no longer opens anything, so destroy its note.", tone: "good" }]
      : ["The old one still counts. You can try again."]);
  } catch (error) {
    if (error instanceof Interrupted) throw error;
    await done(app, "The passphrase was not changed", [{ text: why(app, error), tone: "alarm" }, "", "The old one still counts."]);
  } finally {
    next.fill(0);
  }
}

/** Many people share AgenC's own connection. Its limits are per computer address, so a busy day can slow it down. */
async function connection(app: App): Promise<void> {
  const { ui, talk } = app;
  let trouble: string | null = null;
  for (;;) {
    const now = await talk.ask("connection.get", {});
    const pick = await ui.choose<"own" | "shared" | "back">({
      title: "Solana connection",
      body: [
        ...(trouble === null ? [] : [{ text: trouble, tone: "alarm" as const }, ""]),
        now.own ? `Your own connection is in use: ${letters(now.host, 100)}` : "AgenC's connection is in use. It is free and shared by many people.",
        `If it does not answer, the bot goes on through ${now.own ? "AgenC's" : "Solana's public"} connection until it does.`,
        "", "An own one from a provider such as Helius is quicker on busy days.",
      ],
      idleMs: PAGE_IDLE_MS,
      options: [
        { key: "1", label: "Enter an own key or address", value: "own" },
        ...(now.own ? [{ key: "2", label: "Go back to AgenC's connection", value: "shared" as const }] : []),
        { key: "b", label: "Back", value: "back" },
      ],
      preselected: now.own ? 2 : 1,
    });
    if (pick === "back") return;
    let url: string | null = null;
    if (pick === "own") {
      const answer = await ui.field({
        title: "Your own Solana connection", body: ["Paste a Helius key, or the https address of any Solana connection."],
        label: "Key or address", hidden: false, max: 500, idleMs: PAGE_IDLE_MS, paste: true, hint: (_length, note) => note ?? "",
      });
      if (answer === null) continue;
      const read = connectionFromInput(answer.toString("latin1"));
      answer.fill(0);
      if (!read.ok) {
        trouble = read.message;
        continue;
      }
      url = read.url;
    }
    try {
      const set = await withPassphrase(app, {
        title: "Change the Solana connection",
        body: [url === null ? "AgenC uses its own, shared connection again." : `AgenC checks the connection to ${letters(connectionHost(url), 200)} first, then uses it for everything.`],
        sending: "Checking the connection.",
      }, (secret) => talk.order("connection.set", { secret, url }));
      if (set === null) continue;
      await done(app, "The connection is changed", [set.own ? `In use now: ${letters(set.host, 100)}` : "AgenC's own connection is in use now."]);
      return;
    } catch (error) {
      if (error instanceof Interrupted) throw error;
      trouble = error instanceof LostAnswer ? "AgenC did not answer in time. Look at what is in use now." : why(app, error);
    }
  }
}

/** Another wallet takes the place of this one. The old files stay in a dated folder. */
async function replaceWallet(app: App): Promise<boolean> {
  const { ui, replace } = app;
  const sure = await ui.choose<"back" | "go">({
    title: "Bring back a wallet from its backup",
    body: [
      "The wallet from the backup takes the place of the one that is here now. The one from now is kept in a folder, and only its own passphrase opens it.",
      "",
      { text: "Do this only when the computer the backup is from is gone. Two computers with one wallet get in each other's way.", tone: "strong" },
      "",
      "Limits are off after it. Work of the wallet that is here now stops.",
    ],
    idleMs: PAGE_IDLE_MS,
    options: [{ key: "b", label: "Back, change nothing", value: "back" }, { key: "1", label: "Go on", value: "go" }],
    needsAll: ["go"],
  });
  if (sure === "back") return false;
  const source = await chooseBackup(replace);
  if (source === null) return false;
  // The owner of the wallet that leaves has to agree.
  const agreed = await withPassphrase(app, {
    title: "Let the wallet that is here now go",
    body: ["Type the passphrase of the wallet that is here now."], sending: "Checking it.",
  }, async (secret) => {
    // A wrong one throws here, and the page asks again.
    await app.talk.ask("owner.run", { secret, method: "overview", params: { localOnly: true } });
    return true;
  });
  if (agreed === null) return false;
  app.talk.close();
  const made = await make(replace, source, true);
  if (typeof made === "string") {
    if (made !== "") await done(app, "Nothing was replaced", [{ text: made, tone: "alarm" }]);
    return false;
  }
  app.config = made;
  return true;
}
