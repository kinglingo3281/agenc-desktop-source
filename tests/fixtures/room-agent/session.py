"""Run the launcher of Claude Code's room on this computer, without a machine: its gateway, and its channel on the host's own file.

session.py <launcher> <model disk> <program in place of /agent/claude> <work folder>
"""
import http.server
import os
import runpy
import sys


class OwnPort(http.server.HTTPServer):
    """The room's address is fixed. Here several rooms stand on one computer, so each gets a port of its own."""
    def __init__(self, address, handler):
        super().__init__((address[0], 0), handler)
        room["ADDRESS"] = "127.0.0.1:%d" % self.server_address[1]


launcher, disk, program, work = sys.argv[1:]
room = runpy.run_path(launcher)["session"].__globals__
os.O_DIRECT = 0  # Not every folder for test files takes it.
http.server.HTTPServer = OwnPort
room.update(JOB=[], CLAUDE=program, WORK=work, leave_root=lambda: None)
room["ENV"] = {**room["ENV"], "HOME": work, "TMPDIR": work}
fixed, exchange = room["ADDRESS"], room["Channel"].exchange
# The host knows the room by its fixed address.
room["Channel"].exchange = lambda self, message, *body: exchange(
    self, {**message, "host": fixed} if isinstance(message, dict) and message.get("host") == room["ADDRESS"] else message, *body)
channel = room["Channel"](disk)
sys.exit(room["session"](channel, channel.exchange({"agent": "start"})))
