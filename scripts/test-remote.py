"""Run from repo root. All fixtures, keys and services are temporary and loopback-only."""
from contextlib import ExitStack
from pathlib import Path
import json
import os
import secrets
import socket
import subprocess
import tempfile
import time

with ExitStack() as stack:
    temp = Path(stack.enter_context(tempfile.TemporaryDirectory())).resolve()
    data = temp / 'data'
    root = data / 'test-bucket' / 'sample'
    (root / '目录').mkdir(parents=True)
    (root / '目录/a & b.md').write_text('# Hello')
    (root / 'confirm.txt').write_bytes(b'x' * (1024**2 + 1))
    (root / 'x.png').write_bytes(b'\x89PNG\r\n\x1a\n')
    with (root / 'huge.log').open('wb') as f:
        f.seek(1024**3)
        f.write(b'last page')
    (root / 'link').symlink_to(root / '目录')
    configs = []
    password = secrets.token_hex(16)
    for kind in ('webdav', 's3', 'ssh'):
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0))
            port = sock.getsockname()[1]
        addr = f'127.0.0.1:{port}'
        endpoint = 'http://' + addr
        directory = 'test-bucket/sample'
        if kind == 'ssh':
            for key in ['host','client']:
                subprocess.run(['ssh-keygen','-q','-t','ed25519','-N','','-f',temp/key],check=True)
            (temp/'known').write_text(f'[127.0.0.1]:{port} ' + (temp/'host.pub').read_text())
            (temp/'ssh').write_text(f'#!/bin/sh\nexec /usr/bin/ssh -F /dev/null -i "{temp}/client" -o IdentitiesOnly=yes -o UserKnownHostsFile="{temp}/known" "$@"\n')
            (temp/'ssh').chmod(0o700)
            endpoint = '127.0.0.1'
            directory = str(root).lstrip('/')
            cmd = ['/usr/sbin/sshd','-D','-e','-o','LogLevel=ERROR','-f','/dev/null','-h',temp/'host','-p',str(port),
                   '-o','ListenAddress=127.0.0.1','-o','AuthenticationMethods=publickey',
                   '-o',f'AuthorizedKeysFile={temp}/client.pub','-o',f'PidFile={temp}/pid',
                   '-o','DisableForwarding=yes','-o','Subsystem=sftp internal-sftp','-o','ForceCommand=internal-sftp -R']
        else:
            auth = ['--auth-key','tester,'+password] if kind=='s3' else ['--user','tester','--pass',password]
            cmd = ['rclone','serve',kind,str(data),'--config','/dev/null','--read-only','--addr',addr,*auth]
        proc = subprocess.Popen(cmd)
        stack.callback(proc.wait)
        stack.callback(proc.terminate)
        time.sleep(.6)
        if proc.poll() is not None:
            raise RuntimeError(f'Failed to start {kind}')
        configs.append([dict(id=kind,name=kind,kind=kind,endpoint=endpoint,port=port,
                             user='' if kind=='ssh' else 'tester',region='us-east-1',
                             secretEnv='FS_TEST_KEY',credential='', allowDownload=True, autoOpenBytes=1048576),directory])
    subprocess.run(['cargo','test','--offline','--lib','remote::tests::loopback','--','--ignored','--nocapture'],
                   cwd=Path(__file__).resolve().parents[1]/'apps/desktop/src-tauri',
                   env=dict(os.environ,FS_TEST_CONFIGS=json.dumps(configs),FS_TEST_KEY=password,
                            PATH=str(temp)+os.pathsep+os.environ['PATH']),check=True)
