# Start a program in a pseudo-terminal of its own, as a terminal would, and type into it what was given on stdin.
# What the program prints, the prompt included, goes to stdout unchanged. Exit status: the program's.
#
# A person waits for the shell's prompt before typing, and leaves it only once it has answered; so does this:
#   1. wait until the program has printed something and then stayed silent for a moment — that is a prompt;
#   2. type what was given on stdin, once;
#   3. once the output has grown and then stayed silent for a moment — that is the answer — type "exit";
#   4. wait for the program to end.
import os, pty, select, sys, time

typed = sys.stdin.read().rstrip('\n')
limit, quiet = float(sys.argv[1]), 1.5
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[2], sys.argv[2:])
start = time.time(); out = b''; seen = 0.0; typed_at = None; left = False; status = None


def silent(seconds):
    return time.time() - seen >= seconds


while time.time() - start < limit:
    ready, _, _ = select.select([fd], [], [], 0.25)
    if ready:
        try:
            data = os.read(fd, 4096)
        except OSError:
            break
        if not data:
            break
        out += data; seen = time.time()
    if typed_at is None and out and silent(quiet):
        os.write(fd, typed.encode() + b'\n'); typed_at = time.time(); seen = time.time()
    elif typed_at is not None and not left and silent(quiet) and out.count(b'\n') >= 3:
        os.write(fd, b'exit\n'); left = True; seen = time.time()
    ended, status = os.waitpid(pid, os.WNOHANG)
    if ended:
        break
else:
    os.kill(pid, 9); sys.stderr.write('pty-session: the program did not end within %ss\n' % limit)
try:
    os.close(fd)
except OSError:
    pass
_, status = os.waitpid(pid, 0)
sys.stdout.buffer.write(out); sys.stdout.buffer.flush()
sys.exit(os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else 1)
