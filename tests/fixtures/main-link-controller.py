"""Software-only inherited-socket probe controller; never connects to an installed app.

The startup wait uses the caller's remaining total budget. The original five-second
EOF check starts only after the real module import/peer verification is complete.
No provider may start until the parent has proved EOF and explicitly acknowledged it.
"""
import json
import os
import re
import select
import signal
import socket
import subprocess
import sys
import time


# An inherited link's lines end with ` link=<name> boot=<run id>` (2026-12-06, Tailscale design C2). The name is kept in
# the diagnostic; the random run id is checked and dropped.
BOOT = r'boot=[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
DIAGNOSTIC = re.compile(r'(?:\[ComputerUseMainLink\] \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z |\[ComputerUseMainVerification\] )((?:closed [a-z-]+ after \d+ replies(?: link=(?:primary|reserve)(?= ' + BOOT + r'$))?|(?:prepare-reserve|prepare|recheck) (?:peer-token|peer-pin|process-path|allocation|guest|requirement|signature|process-changed|token-changed)))(?: ' + BOOT + r')?')


def run_probe(binary, bundled, total_ms, startup_delay_ms=0, with_reserve=False):
    if not 0 < total_ms <= 25000 or not 0 <= startup_delay_ms < total_ms:
        raise RuntimeError('invalid software-probe budget')
    started = time.monotonic()
    deadline = started + total_ms / 1000
    parent, child = socket.socketpair()
    reserve_parent, reserve_child = socket.socketpair() if with_reserve else (None, None)
    process = None
    trace, buffered = [], b''

    def remaining():
        value = deadline - time.monotonic()
        if value <= 0:
            raise RuntimeError('software-probe total budget expired')
        return value

    def line():
        nonlocal buffered
        while b'\n' not in buffered:
            if not select.select([process.stdout], [], [], remaining())[0]:
                raise RuntimeError('software-probe output deadline expired')
            chunk = os.read(process.stdout.fileno(), 4096)
            if not chunk:
                raise RuntimeError('software-probe ended before its expected phase')
            buffered += chunk
            if len(buffered) > 8192:
                raise RuntimeError('software-probe output exceeded its bound')
        value, buffered = buffered.split(b'\n', 1)
        return value

    try:
        descriptor = child.fileno()
        env = os.environ.copy()
        env['PORTMGR_COMPUTER_USE_FD'] = str(descriptor)
        env.pop('PORTMGR_COMMUNITY_IDENTITY_FD', None)
        descriptors = (descriptor,)
        if reserve_child is not None:
            env['PORTMGR_COMMUNITY_IDENTITY_FD'] = str(reserve_child.fileno())
            descriptors += (reserve_child.fileno(),)
        if bundled:
            env['PORTMGR_BUNDLED_SIDECAR'] = '1'
        else:
            env.pop('PORTMGR_BUNDLED_SIDECAR', None)
        # Delay the exec/import itself, not the semantic EOF or provider operation.
        command = [binary, str(descriptor)]
        if startup_delay_ms:
            command = [sys.executable, '-c',
                       'import os,sys,time;time.sleep(float(sys.argv[1]));os.execv(sys.argv[2],sys.argv[2:])',
                       str(startup_delay_ms / 1000), *command]
        process = subprocess.Popen(command, pass_fds=descriptors, env=env,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, start_new_session=True)
        child.close()
        if reserve_child is not None:
            reserve_child.close()
        if line() != b'IMPORT_READY':
            raise RuntimeError('expected import-ready before any provider output')
        trace.append('import-ready')
        startup_ms = (time.monotonic() - started) * 1000
        parent.settimeout(min(5, remaining()))
        if parent.recv(1) != b'':
            raise RuntimeError('an unverified parent received a request frame')
        trace.append('socket-eof')
        if reserve_parent is not None:
            reserve_parent.settimeout(min(5, remaining()))
            if reserve_parent.recv(1) != b'':
                raise RuntimeError('an unverified reserve received a request frame')
            trace.append('reserve-eof')
        if buffered or select.select([process.stdout], [], [], 0)[0]:
            raise RuntimeError('provider output preceded parent acknowledgement')
        process.stdin.write(b'PROVIDER\n')
        process.stdin.flush()
        trace.append('parent-ack')
        if line() != b'PROVIDER_STARTED':
            raise RuntimeError('expected provider start after parent acknowledgement')
        trace.append('provider-started')
        result = json.loads(line())
        trace.append('result')
        out, err = process.communicate(timeout=remaining())
        # The link names why it closed, one line per link (2026-11-07). Nothing else may reach stderr.
        diagnostics = err.decode('utf-8', 'strict').splitlines() if err else []
        if process.returncode != 0 or buffered or out or not all(DIAGNOSTIC.fullmatch(entry) for entry in diagnostics):
            raise RuntimeError('software-probe did not finish cleanly')
        return {'result': result, 'trace': trace, 'startupMs': startup_ms,
                'diagnostics': [DIAGNOSTIC.fullmatch(entry).group(1) for entry in diagnostics],
                'elapsedMs': (time.monotonic() - started) * 1000}
    finally:
        child.close()
        parent.close()
        if reserve_parent is not None:
            reserve_parent.close()
        if reserve_child is not None:
            reserve_child.close()
        if process is not None and process.poll() is None:
            # Only this controller's isolated software-fixture process group, never an app/worker.
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.communicate(timeout=1)


if __name__ == '__main__':
    try:
        binary, mode, total, delay = sys.argv[1:]
        if mode not in ('bundled', 'unsupported', 'bundled-with-reserve'):
            raise RuntimeError('invalid software-probe mode')
        print(json.dumps(run_probe(binary, mode != 'unsupported', int(total), int(delay), mode == 'bundled-with-reserve')))
    except Exception as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
