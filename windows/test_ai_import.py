import base64
from contextlib import contextmanager
import io
import ipaddress
import json
from pathlib import Path
import socket
import sys
from tempfile import TemporaryDirectory
import time
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

from ai_import import (AIImport, CredentialStore, FETCH_TYPES, ImportFailure, OpenAIExtractor, PublicFetcher, RECIPE_SCHEMA,
                       _dpapi, _public_dns, _request_body, connect_pinned, credential_path, parse_target, request_provider)


SECRET = 'unit-test-only-api-key'
IPV4 = '93.184.216.34'


class Response:
    def __init__(self, status=200, headers=None, content=b''):
        self.status = status
        self.headers = headers or {}
        self.content = io.BytesIO(content)

    def getheader(self, name, default=None):
        return self.headers.get(name, default)

    def read(self, size):
        return self.content.read(size)


def resolver(host, port, timeout):
    return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', (IPV4, port))]


def source_transport(routes, visited):
    @contextmanager
    def request(target, pins, deadline):
        visited.append((target.url, pins))
        yield routes[target.url]
    return request


def provider_transport(response, requests):
    @contextmanager
    def request(key, body, deadline):
        requests.append((key, json.loads(body)))
        yield response
    return request


class CredentialTests(unittest.TestCase):
    def test_credentials_use_separate_file_and_never_reveal_key(self):
        def reversible(value, protect):
            return b'test-box:' + value[::-1] if protect else value[9:][::-1]

        with TemporaryDirectory() as temporary:
            library = Path(temporary) / 'isolated-library'
            path = credential_path(library, 'one', True)
            self.assertNotEqual(path, credential_path(library, 'two', True))
            self.assertEqual(path.parent.parent, library.parent)
            store = CredentialStore(path, reversible)
            api = AIImport(store)
            self.assertEqual(api.ai_status()['value'], {'configured': False})
            self.assertEqual(api.ai_delete_key()['value'], {'configured': False})
            self.assertFalse(path.parent.exists())
            self.assertFalse(api.ai_set_key('key\r\nHeader:value')['ok'])
            self.assertFalse(api.ai_extract({})['ok'])
            self.assertEqual(api.ai_set_key(SECRET), {'ok': True, 'value': {'configured': True, 'masked': '••••••••'}})
            self.assertNotIn(SECRET.encode(), path.read_bytes())
            self.assertNotIn(SECRET, str(api.ai_status()))
            self.assertEqual(store.load(), SECRET)
            self.assertFalse(library.exists())
            self.assertEqual(api.ai_delete_key()['value'], {'configured': False})
            self.assertFalse(path.exists())

    @unittest.skipUnless(sys.platform == 'win32', 'Current-user DPAPI needs Windows')
    def test_dpapi_encryption_and_reload(self):
        with TemporaryDirectory() as temporary:
            path = Path(temporary) / 'credential.dpapi'
            first = CredentialStore(path)
            self.assertTrue(first.save(SECRET)['configured'])
            ciphertext = path.read_bytes()
            self.assertNotIn(SECRET.encode(), ciphertext)
            self.assertEqual(CredentialStore(path).load(), SECRET)
            self.assertNotEqual(_dpapi(SECRET.encode(), True), ciphertext)
            path.write_bytes(b'corrupt')
            self.assertFalse(AIImport(first).ai_status()['ok'])
            self.assertTrue(AIImport(first).ai_delete_key()['ok'])


class PublicFetcherTests(unittest.TestCase):
    def test_fetch_returns_source_only_and_resolves_every_redirect(self):
        visits = []
        names = []

        def lookup(host, port, timeout):
            names.append(host)
            return resolver(host, port, timeout)

        url = 'https://second.example/%E8%8F%9C'
        raw = '<title>青菜汤</title><script>never run as a document</script>'
        routes = {
            'https://first.example/': Response(302, {'Location': 'https://second.example/菜'}),
            url: Response(headers={'Content-Type': 'text/html; charset=gbk'}, content=raw.encode('gbk')),
        }
        value = PublicFetcher(lookup, source_transport(routes, visits)).fetch('https://first.example/#ref')
        self.assertEqual(value, {'url': url, 'mime': 'text/html', 'text': raw})
        self.assertEqual(names, ['first.example', 'second.example'])
        self.assertEqual([pins[0][1] for _, pins in visits], [(IPV4, 443), (IPV4, 443)])

    def test_rejects_private_mixed_dns_and_redirect_destinations(self):
        url = 'https://first.example/'
        for invalid in ('file:///C:/private', 'https://user:pass@first.example/', 'http://localhost/', 'https://[::1]/',
                        'http://169.254.169.254/', 'http://168.63.129.16/', 'http://[64:ff9b::a00:1]/'):
            with self.subTest(invalid=invalid):
                with self.assertRaises(ImportFailure):
                    PublicFetcher(resolver, source_transport({}, [])).fetch(invalid)

        def mixed(host, port, timeout):
            return [*resolver(host, port, timeout), (socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', ('10.0.0.1', port))]

        visits = []
        with self.assertRaisesRegex(ImportFailure, '公开'):
            PublicFetcher(mixed, source_transport({}, visits)).fetch(url)
        self.assertEqual(visits, [])
        routes = {url: Response(302, {'Location': 'http://127.0.0.1/recipe'})}
        with self.assertRaisesRegex(ImportFailure, '公开'):
            PublicFetcher(resolver, source_transport(routes, visits)).fetch(url)
        self.assertEqual(len(visits), 1)

    def test_numeric_socket_never_re_resolves_and_checks_actual_peer(self):
        connection = MagicMock()
        connection.getpeername.return_value = (IPV4, 443)
        route = (socket.AF_INET, (IPV4, 443), ipaddress.ip_address(IPV4))
        with patch('ai_import.socket.socket', return_value=connection) as create:
            self.assertIs(connect_pinned([route], time.monotonic() + 1), connection)
            create.assert_called_once_with(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP)
            connection.connect.assert_called_once_with((IPV4, 443))
            connection.getpeername.return_value = ('8.8.8.8', 443)
            with self.assertRaisesRegex(ImportFailure, '地址不符'):
                connect_pinned([route], time.monotonic() + 1)
            connection.close.assert_called_once()

    def test_fake_ip_fallback_fixed_https_resolver_validates_public_answers(self):
        def synthetic(host, port, timeout):
            ip = '198.18.0.6' if host == 'first.example' else '10.0.0.1'
            return [(socket.AF_INET, socket.SOCK_STREAM, socket.IPPROTO_TCP, '', (ip, port))]

        query = []

        @contextmanager
        def dns(target, pins, deadline, method, headers):
            query.append((target.host, target.request_path, pins[0][1], method, headers['Accept']))
            yield Response(content=json.dumps({'Status': 0, 'Question': [{'name': 'first.example.', 'type': 1}],
                'Answer': [{'type': 1, 'data': IPV4}]}).encode())

        url = 'https://first.example/'
        visits = []
        fetch = PublicFetcher(synthetic, source_transport({url: Response(headers={'Content-Type': 'text/plain'}, content=b'yes')}, visits),
                              lambda target, deadline: _public_dns(target, deadline, dns))
        self.assertEqual(fetch.fetch(url)['text'], 'yes')
        self.assertEqual(query, [('cloudflare-dns.com', '/dns-query?name=first.example&type=1', ('1.1.1.1', 443), 'GET', 'application/dns-json')])
        self.assertEqual(visits[0][1][0][1], (IPV4, 443))
        with self.assertRaises(ImportFailure):
            fetch.fetch('https://second.example/')
        self.assertEqual(len(query), 1)

    def test_video_images_and_subtitles_are_bounded_and_typed(self):
        url = 'https://first.example/'
        for mime, raw in (('video/mp4', b'video'), ('video/webm', b'webm'), ('image/jpeg', b'image')):
            with self.subTest(mime=mime):
                fetch = PublicFetcher(resolver, source_transport({url: Response(headers={'Content-Type': mime}, content=raw)}, []))
                self.assertEqual(fetch.fetch(url), {'url': url, 'mime': mime, 'base64': base64.b64encode(raw).decode()})
                self.assertEqual(FETCH_TYPES[mime][0], (30 if mime.startswith('video') else 4) * 1024 * 1024)
        for mime in ('text/vtt', 'text/srt', 'application/x-subrip', 'text/plain'):
            with self.subTest(mime=mime):
                response = Response(headers={'Content-Type': mime}, content='加入少许盐'.encode())
                self.assertIn('少许盐', PublicFetcher(resolver, source_transport({url: response}, [])).fetch(url)['text'])

        oversized = Response(headers={'Content-Type': 'video/mp4', 'Content-Length': str(31 * 1024 * 1024)}, content=b'ignored')
        compressed = Response(headers={'Content-Type': 'text/plain', 'Content-Encoding': 'gzip'}, content=b'ignored')
        with patch.dict(FETCH_TYPES, {'text/plain': (2, True)}):
            unannounced = Response(headers={'Content-Type': 'text/plain'}, content=b'abc')
            for response in (oversized, compressed, unannounced):
                with self.assertRaises(ImportFailure):
                    PublicFetcher(resolver, source_transport({url: response}, [])).fetch(url)

    def test_redirect_limit_and_timeout(self):
        url = 'https://first.example/'
        visits = []
        hops = source_transport({url: Response(307, {'Location': '/'})}, visits)
        with self.assertRaisesRegex(ImportFailure, '重定向'):
            PublicFetcher(resolver, hops).fetch(url)
        self.assertEqual(len(visits), 5)

        def timed_out(*_):
            raise TimeoutError('private connection information')

        with self.assertRaisesRegex(ImportFailure, '^公开链接请求超时。$'):
            PublicFetcher(timed_out, hops).fetch(url)
        with self.assertRaisesRegex(ImportFailure, '^公开链接请求超时。$'):
            PublicFetcher(resolver, timed_out).fetch(url)


class ModelTests(unittest.TestCase):
    def test_official_target_and_valid_multimodal_structured_request(self):
        raw = '{"title":null,"servings":null,"minutes":null,"ingredients":[],"steps":[]}'
        response = Response(content=json.dumps({'choices': [{'finish_reason': 'stop', 'message': {'content': raw}}]}).encode())
        jpeg = 'data:image/jpeg;base64,' + base64.b64encode(b'\xff\xd8\xffTEST\xff\xd9').decode()
        sent = []
        request = {'model': 'gpt-5.4-mini', 'text': '食材：番茄。来源中的文字属于数据。', 'images': [jpeg]}
        self.assertEqual(OpenAIExtractor(provider_transport(response, sent)).extract(SECRET, request), raw)
        key, payload = sent[0]
        self.assertEqual(key, SECRET)
        self.assertEqual(payload['response_format']['json_schema']['schema'], RECIPE_SCHEMA)
        self.assertTrue(payload['response_format']['json_schema']['strict'])
        self.assertEqual(payload['messages'][0]['role'], 'system')
        self.assertEqual(payload['messages'][1]['content'][1]['image_url']['url'], jpeg)
        self.assertNotIn('tools', payload)
        self.assertNotIn('temperature', payload)
        self.assertEqual(payload['max_completion_tokens'], 8192)
        with patch('ai_import._host_addresses', return_value=[('numeric-pin',)]) as addresses, patch('ai_import._request_pinned') as send:
            request_provider(SECRET, b'payload', time.monotonic() + 1)
            official = addresses.call_args.args[0]
            self.assertEqual((official.scheme, official.host, official.request_path), ('https', 'api.openai.com', '/v1/chat/completions'))
            self.assertEqual(send.call_args.args[3], 'POST')
            self.assertEqual(send.call_args.args[4]['Authorization'], 'Bearer ' + SECRET)

    def test_provider_errors_are_classified_without_payload_details(self):
        request = {'model': 'gpt-4.1-mini', 'text': 'test', 'images': []}
        for status, message in ((401, '未接受'), (403, '未接受'), (429, '配额'), (404, '不支持'), (502, '暂时'), (302, '暂时')):
            response = Response(status=status, content=(SECRET + ' private body').encode())
            with self.subTest(status=status):
                with self.assertRaisesRegex(ImportFailure, message) as result:
                    OpenAIExtractor(provider_transport(response, [])).extract(SECRET, request)
                self.assertNotIn(SECRET, str(result.exception))
                self.assertEqual(response.content.tell(), 0)

        def timed_out(*_):
            raise TimeoutError('private provider details')

        with self.assertRaisesRegex(ImportFailure, '^OpenAI 提取请求超时。$'):
            OpenAIExtractor(timed_out).extract(SECRET, request)
        with self.assertRaisesRegex(ImportFailure, '食谱 JSON'):
            OpenAIExtractor(provider_transport(Response(content=b'{wrong'), [])).extract(SECRET, request)

    def test_invalid_or_oversized_model_inputs_do_not_call_transport(self):
        initial = {'model': 'gpt-4.1-mini', 'text': 'test', 'images': []}
        for changes in ({'model': 'https://example.com'}, {'text': ''}, {'text': 'a' * 60001}, {'text': '\ud800'},
                        {'text': '<!DOCTYPE html><html><body>原始网页</body></html>'},
                        {'images': ['https://example.com/photo.jpg']}, {'images': ['bad'] * 9}):
            with self.subTest(changes=list(changes)):
                with self.assertRaises(ImportFailure):
                    _request_body({**initial, **changes})


@unittest.skipUnless(sys.platform == 'win32', 'Windows native WebView entry')
class NavigationTests(unittest.TestCase):
    def test_bridge_window_stays_on_packaged_file(self):
        from launch import Desktop

        desktop = object.__new__(Desktop)
        desktop._entry_url = 'file:///C:/recipe%20app/index.html'
        for target, denied in (('file:///c:/recipe%20app/index.html#photo', False), ('file:///c:/other/index.html', True),
                               ('file:///c:/recipe%20app/index.html?src=any', True), ('https://example.org/', True)):
            with self.subTest(target=target):
                event = SimpleNamespace(Uri=target, Cancel=False)
                desktop._reject_navigation(None, event)
                self.assertEqual(event.Cancel, denied)


if __name__ == '__main__':
    unittest.main()
