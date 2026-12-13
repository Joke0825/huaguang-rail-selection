"""Read-only checks for the public Tencent site. Uses the OS trust store."""
from http.client import HTTPConnection, HTTPSConnection, HTTPException
import json
import sys

DOMAIN = 'huaguangshiji.online'


def fetch(scheme, host, path, expected):
    client = HTTPSConnection if scheme == 'https' else HTTPConnection
    connection = client(host, timeout=12)
    try:
        connection.request('GET', path, headers={'Cache-Control': 'no-cache'})
        response = connection.getresponse()
        if response.status != expected:
            raise ValueError(f'{scheme}://{host}{path} 应返回 {expected}，实际返回 {response.status}')
        return response.getheader('Location'), response.read()
    finally:
        connection.close()


def check():
    path = '/?check=rail'
    for scheme, host in [('http', DOMAIN), ('http', 'www.' + DOMAIN), ('https', 'www.' + DOMAIN)]:
        location, _ = fetch(scheme, host, path, 308)
        if location != 'https://' + DOMAIN + path:
            raise ValueError(f'{host} 跳转目标与预期不一致')
    print('主域名和 www 跳转正常')

    def read(path):
        return fetch('https', DOMAIN, path, 200)[1]

    homepage = read('/')
    if b'id="rail-map"' not in homepage or b'https://beian.miit.gov.cn/' not in homepage:
        raise ValueError('未找到选线地图或备案链接')
    for asset in ['/app.js', '/map.js', '/core.mjs', '/modes.mjs', '/network-layers.mjs',
                  '/admin.js', '/styles.css', '/assets/huaguang-logo.png']:
        if not read(asset):
            raise ValueError(f'{asset} 文件为空')
    if not json.loads(read('/data/administrative.json')):
        raise ValueError('行政区划数据为空')
    print('HTTPS、首页、地图和静态资源正常')
    for prefix, label in [('/api', '高铁'), ('/api/conventional', '普铁')]:
        data = json.loads(read(prefix + '/data'))
        routes = data['routes']
        if not routes or not data['geo']['stations'] or not all(route.get('stops') for route in routes):
            raise ValueError(f'{label}线路或站点不完整')
        if data['version']['id'] != json.loads(read(prefix + '/version'))['id']:
            raise ValueError(f'{label}线路版本与当前版本不一致，请确认是否正在发布')
        fetch('https', DOMAIN, prefix + '/admin', 401)
        print(f'{label} {len(routes)} 条，已核对版本和管理权限')
    fetch('https', DOMAIN, '/api/launcher', 404)
    print('公网检查通过')


if __name__ == '__main__':
    try:
        check()
    except (HTTPException, OSError, ValueError, KeyError, TypeError) as exc:
        print(f'检查失败，{exc}', file=sys.stderr)
        sys.exit(1)
