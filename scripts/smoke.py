"""Exercise a newly built application's first-run setup and authenticated CRUD."""
import http.client
import json
from pathlib import Path
import re
import secrets
import socket
import sys
import time
from html.parser import HTMLParser
from http.cookies import SimpleCookie
from urllib.parse import urlencode

class Connection(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30)
        self.sock.connect(sys.argv[1])

class Inputs(HTMLParser):
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'input' and attrs.get('name') == '_csrf':
            self.token = attrs.get('value', '')
        if tag == 'meta' and attrs.get('name') == 'csrf-token':
            self.token = attrs.get('content', '')

cookies = SimpleCookie()
token = ''
def call(path, values=None):
    global token
    headers = {'Host': 'acde.local', 'Accept': 'text/html', 'x-dopame-document': 'upstream',
               'Cookie': '; '.join(f'{k}={v.value}' for k, v in cookies.items())}
    body = None
    if values is not None:
        headers['Content-Type'] = 'application/x-www-form-urlencoded'
        body = urlencode(dict(values, _csrf=token))
    conn = Connection('acde.local')
    conn.request('GET' if values is None else 'POST', path, body, headers)
    reply = conn.getresponse()
    for key, value in reply.getheaders():
        if key.lower() == 'set-cookie':
            cookies.load(value)
    text = reply.read().decode(errors='replace')
    conn.close()
    if reply.status >= 400:
        raise RuntimeError(f'{path}: HTTP {reply.status}: {re.sub("<[^>]+>", " ", text)[-300:]}')
    parser = Inputs()
    parser.feed(text)
    token = getattr(parser, 'token', token)
    return reply.getheader('Location'), text

for _ in range(240):
    try:
        state = json.loads(call('/_dopame/ready')[1])
        if state['failure']:
            raise RuntimeError(state['status'])
        if state['ready']:
            break
    except (ConnectionError, FileNotFoundError):
        pass
    time.sleep(1)
else:
    raise TimeoutError('Packaged services did not start')

def check(ok, message):
    if not ok:
        raise RuntimeError(message)
    print(message, flush=True)

password_file = Path(sys.argv[2])
if password_file.exists():
    call('/auth/login')
    call('/auth/login', dict(email='qa@example.test', password=password_file.read_text()))
    _, page = call('/page/Desk')
    check('Dopame acceptance row' in page, 'After restart the original page and row still exist')
    call('/view/NewEntry', dict(title='Second session row', count='9'))
    _, page = call('/page/Desk')
    check(all(label in page for label in ['Dopame acceptance row', 'Second session row']),
          'Reopened form adds another row to the same list')
    sys.exit(0)

password_file.write_text(secrets.token_urlsafe(24))
path, text = call('/')
check(path is not None and 'create_first_user' in path, 'Fresh data opens first-admin setup')
call(path)
check(bool(token), 'Setup form supplies a CSRF token')
path, _ = call(path, dict(email='qa@example.test', password=password_file.read_text(), default_language='en'))
check(path == '/', 'Created first administrator')
call('/table/new')
path, _ = call('/table/', dict(name='Notebook'))
check(bool(path and re.search(r'/table/\d+', path)), 'Created Notebook table')
tid = int(path.split('/')[-1])
for name, typ in [('title', 'String'), ('count', 'Integer')]:
    call('/field/new/' + str(tid))
    ctx = dict(table_id=tid, name=name, label=name, type=typ, required=False)
    path, _ = call('/field/', dict(stepName='Attributes', contextEnc=json.dumps(ctx)))
    check(bool(path and '/table/' in path), 'Created field ' + name)

for tmpl, name in [('List', 'Entries'), ('Edit', 'NewEntry')]:
    call('/viewedit/new')
    path, _ = call('/viewedit/save', dict(viewtemplate=tmpl, table_name='Notebook', name=name, min_role=1))
    check(bool(path and name in path), 'Created ' + tmpl + ' view')
    call(path)
    fields = [dict(type='Field', field_name=n) for n in ['title','count']]
    ctx = dict(table_id=tid, viewname=name, columns=fields)
    if tmpl == 'List':
        ctx['default_state'] = {}
        values = dict(stepName='Options', _row_click_type='Nothing', _cell_valign='Middle')
    else:
        for f in fields:
            f['fieldview'] = 'edit'
        fields.append(dict(type='Action', rndid='save01', minRole=1, action_name='Save', action_style='btn-primary'))
        ctx['layout'] = dict(above=[dict(f, type=f['type'].lower()) for f in fields])
        values = dict(stepName='Edit options', destination_type='View', view_when_done='Entries')
    path, _ = call('/viewedit/config/'+name, dict(values, contextEnc=json.dumps(ctx)))
    check(bool(path and path.startswith('/viewedit')), 'Saved ' + name + ' configuration')

call('/pageedit/new')
props = dict(name='Desk', title='Desk', description='Test page', min_role=1)
path, _ = call('/pageedit/edit-properties', props)
check(bool(path and '/pageedit/edit/Desk' in path), 'Created combined page')
call(path)
layout = dict(above=[dict(type='view', view=n, name=n, state='fixed') for n in ['NewEntry','Entries']])
path, _ = call('/pageedit/edit/Desk', dict(stepName='Layout', contextEnc=json.dumps(props), columns='[]', layout=json.dumps(layout)))
check(bool(path and '/pageedit' in path), 'Saved two views in the page layout')
_, text = call('/page/Desk')
check('name="title"' in text, 'Combined page renders the edit form')
path, text = call('/view/NewEntry', dict(title='Dopame acceptance row', count='7'))
_, text = call('/page/Desk')
check('Dopame acceptance row' in text, 'Combined page lists the submitted row')
