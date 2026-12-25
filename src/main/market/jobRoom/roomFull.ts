// A room sends its whole conversation with every request, and the images of all rooms but Claude Code's send 512 KB at most. A
// job that got there would end without a word of an answer. So its model knows from the start how much the room holds, hears in
// time that it has to come to an end, and at last gets no more commands. No image of a room has to change for it.

/** The longest request of such a room, in bytes. */
export const ROOM_REQUEST = 512 * 1024;
/** From the first on, what is left is just enough to finish the job's files. From the second on the output of one more command might not fit: up to 64 KB, more as JSON. */
const LAST_STEPS = ROOM_REQUEST - 192 * 1024, LAST_COMMAND = ROOM_REQUEST - 96 * 1024;

/** What the model reads with its job. */
export const ROOM_HOLDS = "This room holds about 400 KB of conversation in all, with everything your commands print, so print only what you need of long files. When it is nearly full, a line from AgenC behind a command's output says so.";
/** That line. Only the model reads it: the room does not hear of it. */
export const NEARLY_FULL = "\n\nFrom AgenC: this conversation is nearly as long as the job room can hold. Do only what must still be done, with short output, and then give your final answer.";
/** `weight`: what the room's conversation weighs, in bytes. */
export const nearlyFull = (weight: number): boolean => weight > LAST_STEPS;

/** The longest command, in bytes, that the supervisor in the rooms' images runs (`MAX_COMMAND` in guest/acp/toolroom.py). */
const LONGEST_COMMAND = 32 * 1024;
const notRun = (why: string) => `echo "This command was not run: ${why}"; exit 1`;
const TOO_LONG = notRun(`it is longer than ${LONGEST_COMMAND / 1024} KB. Write a long file with several commands, each shorter than that.`);
const NO_MORE = notRun("this conversation is as long as the job room can hold. Give your final answer now, from what you have.");
const TOO_MANY = notRun("your last answer asked for more commands than the job room can take at once. Ask for it again if you still need it.");
/**
 * The words that run in place of a command the room cannot take, or null. The model reads them as the output of its own, and goes on.
 * `since`: what the commands of the same answer before this one may have added to `weight`, where the host has not seen it yet.
 */
export function insteadOf(command: string, weight: number, since = 0): string | null {
  if (Buffer.byteLength(command) > LONGEST_COMMAND) return TOO_LONG;
  if (weight > LAST_COMMAND) return NO_MORE;
  return weight + since > LAST_COMMAND ? TOO_MANY : null;
}
