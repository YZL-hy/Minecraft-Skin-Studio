#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""MC皮肤工坊 · 本地服务（仅使用 Python 标准库）。

职责：
  1. 只监听 127.0.0.1，托管同目录的 MC皮肤工坊.html（/ 与 /index.html）。
  2. 转发 Mojang 官方与 LittleSkin 的公开角色查询（避免浏览器 CORS 限制）。
  3. 代理官方 / LittleSkin 皮肤纹理（严格白名单 + PNG 校验 + 大小/超时限制）。

启动：
  python server.py [--port 8765] [--no-open]

注意：本服务只读、无账号、无上传、不保存任何用户凭据。
"""

import argparse
import base64
import errno
import http.client
import http.server
import json
import os
import re
import socket
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

# ---------------------------------------------------------------------------
# 基本常量
# ---------------------------------------------------------------------------

APP_NAME = "MC皮肤工坊"
APP_VERSION = "1.1.0"
SERVER_ID = "MCSkinWorkshop/1.1"

HOST = "127.0.0.1"
DEFAULT_PORT = 8765
PORT_SCAN_LIMIT = 50  # 端口被占用时，最多向后尝试 50 个端口

PAGE_FILENAME = "MC皮肤工坊.html"
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PAGE_PATH = os.path.join(BASE_DIR, PAGE_FILENAME)

USER_AGENT = "MCSkinWorkshop/1.1 (local launcher; Python-urllib)"

# 上游请求超时与响应体限制
# 查询最坏路径：名字主接口 7s + 备用名字接口 7s + 档案 7s ≈ 21s，配合页面 22s 的
# 查询超时；纹理下载单次 10s、整体 15s，配合页面 30s 的下载超时。
API_TIMEOUT = 7.0           # 查询接口：单次网络操作超时（秒）
TEXTURE_TIMEOUT = 10.0      # 纹理下载：单次网络操作超时（秒）
TEXTURE_DEADLINE = 15.0     # 纹理下载：整体读取时限（秒）
MAX_JSON_BYTES = 1024 * 1024            # 上游 JSON 最大 1 MB
MAX_TEXTURE_BYTES = 8 * 1024 * 1024     # 纹理 PNG 最大 8 MB（与说明文档一致）
MAX_QUERY_LEN = 128
MAX_URL_LEN = 512
MAX_REQUEST_PATH = 4096
READ_CHUNK = 64 * 1024

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

# 站点图标（16×16，PNG 压缩的 ICO，190 字节；内嵌避免浏览器自动请求 /favicon.ico 时 404）。
FAVICON_ICO = base64.b64decode(
    "AAABAAEAEBAAAAEAIACoAAAAFgAAAIlQTkcNChoKAAAADUlIRFIAAAAQAAAAEAgGAAAAH/P/"
    "YQAAAG9JREFUeNpj4BaU+E8JZqCaARy8QmCse2U/XgxTh9MAYjGGATDTvx0JxothrqSdAV4G"
    "CmD8YmcXCoaJE2UAumZkQwgaAFMsJKEAxuhsvAbEvbqC03YYBqkhygXoNsMw0V7AhXEaQHFC"
    "ojgpD1huBACYI80+rn9Y6gAAAABJRU5ErkJggg=="
)

# 上游公开接口（只读）
OFFICIAL_NAME_URL = "https://api.mojang.com/users/profiles/minecraft/{name}"
OFFICIAL_NAME_FALLBACK_URL = (
    "https://api.minecraftservices.com/minecraft/profile/lookup/name/{name}"
)
OFFICIAL_PROFILE_URL = (
    "https://sessionserver.mojang.com/session/minecraft/profile/{uuid}"
)
LITTLESKIN_NAME_URL = (
    "https://littleskin.cn/api/yggdrasil/api/users/profiles/minecraft/{name}"
)
LITTLESKIN_PROFILE_URL = (
    "https://littleskin.cn/api/yggdrasil/sessionserver/session/minecraft/profile/{uuid}"
)

# 查询与纹理地址白名单
HEX32_RE = re.compile(r"^[0-9a-fA-F]{32}$")
NAME_RE = re.compile(r"^[A-Za-z0-9_]{1,16}$")
OFFICIAL_TEXTURE_PATH_RE = re.compile(r"^/texture/[0-9a-fA-F]{64}$")
LITTLESKIN_TEXTURE_PATH_RE = re.compile(r"^/textures/[0-9a-fA-F]{32,128}$")


# ---------------------------------------------------------------------------
# 异常
# ---------------------------------------------------------------------------

class ApiError(Exception):
    """带 HTTP 状态码、机器可读 code 与中文消息的接口错误。"""

    def __init__(self, status, code, message, headers=None):
        super().__init__(message)
        self.status = int(status)
        self.code = str(code)
        self.message = str(message)
        self.headers = dict(headers or {})


class TextureUrlError(ValueError):
    """纹理地址不在允许范围内。"""


class StartupError(Exception):
    """本地服务无法启动（例如端口全部不可用）。"""


# ---------------------------------------------------------------------------
# 上游 HTTP 访问
# ---------------------------------------------------------------------------

class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """纹理代理不跟随重定向，避免被跳转到白名单之外的地址。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_DEFAULT_OPENER = urllib.request.build_opener()
_TEXTURE_OPENER = urllib.request.build_opener(_NoRedirectHandler())


def _upstream_headers(accept):
    return {
        "User-Agent": USER_AGENT,
        "Accept": accept,
        "Accept-Encoding": "identity",
    }


def _clean_retry_after(value):
    """只透传可安全放进 HTTP 头的 ASCII Retry-After（数字或 HTTP-date）。"""
    if not value:
        return None
    text = str(value).strip()
    if not text or len(text) > 64:
        return None
    if any(ord(ch) < 0x20 or ord(ch) > 0x7E for ch in text):
        return None
    return text


def _read_error_body(exc, limit=4096):
    """读取并丢弃错误响应体；失败也不影响后续处理。"""
    try:
        exc.read(limit)
    except Exception:
        pass
    finally:
        try:
            exc.close()
        except Exception:
            pass


def _close_http_error(exc):
    try:
        exc.close()
    except Exception:
        pass


def fetch_json(url, timeout=API_TIMEOUT):
    """请求上游 JSON 接口。

    返回 (status, data)：status 为 200/204/404/410 等；204、404、410 或空响应时
    data 为 None。其他异常统一转成 ApiError（429/400/502），由调用方映射成业务错误。
    """
    req = urllib.request.Request(
        url, headers=_upstream_headers("application/json"), method="GET"
    )
    try:
        with _DEFAULT_OPENER.open(req, timeout=timeout) as resp:
            status = resp.status
            raw = resp.read(MAX_JSON_BYTES + 1)
    except urllib.error.HTTPError as exc:
        status = exc.code
        retry_after = None
        try:
            retry_after = _clean_retry_after(
                exc.headers.get("Retry-After") if exc.headers else None
            )
        except Exception:
            retry_after = None
        if status in (204, 404, 410):
            _close_http_error(exc)
            return status, None
        _read_error_body(exc)
        if status == 400:
            raise ApiError(
                400,
                "invalid_query",
                "上游接口拒绝了这个查询（HTTP 400），请检查角色名或 UUID 是否正确。",
            )
        if status == 429:
            headers = {"Retry-After": retry_after} if retry_after else None
            raise ApiError(
                429,
                "rate_limited",
                "上游接口请求过于频繁（HTTP 429），请稍等片刻再重试。",
                headers=headers,
            )
        if status == 403:
            raise ApiError(
                502,
                "upstream_error",
                "上游皮肤服务拒绝访问（HTTP 403），请稍后重试。",
            )
        raise ApiError(
            502,
            "upstream_error",
            "上游皮肤服务返回异常（HTTP %d），请稍后重试。" % status,
        )
    except (socket.timeout, TimeoutError):
        raise ApiError(
            502, "upstream_timeout", "连接上游皮肤服务超时，请检查网络后重试。"
        )
    except urllib.error.URLError as exc:
        reason = exc.reason
        if isinstance(reason, (socket.timeout, TimeoutError)) or "timed out" in str(
            reason
        ).lower():
            raise ApiError(
                502, "upstream_timeout", "连接上游皮肤服务超时，请检查网络后重试。"
            )
        raise ApiError(
            502,
            "upstream_unreachable",
            "无法连接上游皮肤服务，请检查网络连接或系统代理设置后重试。",
        )
    except (OSError, http.client.HTTPException):
        raise ApiError(
            502, "upstream_unreachable", "与上游皮肤服务的连接中断，请稍后重试。"
        )

    if len(raw) > MAX_JSON_BYTES:
        raise ApiError(
            502, "upstream_bad_response", "上游返回的数据过大，已拒绝处理。"
        )
    if status == 204 or not raw.strip():
        return status, None
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise ApiError(
            502, "upstream_bad_response", "上游皮肤服务返回的数据格式异常。"
        )
    return status, data


# ---------------------------------------------------------------------------
# 查询参数解析与规范化
# ---------------------------------------------------------------------------

def normalize_uuid(value):
    """把 32 位 hex（可带连字符）规范化为小写无连字符 UUID；否则返回 None。"""
    if not isinstance(value, str):
        return None
    compact = value.strip().replace("-", "")
    if HEX32_RE.match(compact):
        return compact.lower()
    return None


def classify_query(raw_query):
    """判断查询内容是 UUID 还是角色名。

    返回 ("uuid", 32位hex) 或 ("name", 原角色名)。非法输入抛出 ApiError(400)。
    """
    q = (raw_query or "").strip()
    if not q:
        raise ApiError(
            400, "invalid_query", "查询内容不能为空，请输入角色名或 UUID。"
        )
    if len(q) > MAX_QUERY_LEN:
        raise ApiError(
            400, "invalid_query", "查询内容过长，请输入角色名或 32 位 UUID。"
        )
    compact = q.replace("-", "")
    if len(compact) == 32 and HEX32_RE.match(compact):
        return "uuid", compact.lower()
    if NAME_RE.match(q):
        return "name", q
    raise ApiError(
        400,
        "invalid_query",
        "查询内容格式不正确：请输入角色名（1-16 位字母、数字或下划线）"
        "或 32 位十六进制 UUID（可带连字符）。",
    )


def normalize_texture_url(raw_url):
    """校验并规范化纹理地址；不在白名单内时抛出 TextureUrlError。

    仅允许：
      - http(s)://textures.minecraft.net/texture/<64 位十六进制>（http 升级为 https）
      - http(s)://littleskin.cn/textures/<32-128 位十六进制哈希>（http 升级为 https）
    禁止用户信息、非标准端口、查询参数、片段、重定向与路径穿越。
    """
    if not isinstance(raw_url, str):
        raise TextureUrlError("纹理地址无效")
    value = raw_url.strip()
    if not value:
        raise TextureUrlError("纹理地址为空")
    if len(value) > MAX_URL_LEN:
        raise TextureUrlError("纹理地址过长")
    if "\\" in value:
        raise TextureUrlError("纹理地址包含非法字符")
    for ch in value:
        if ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F:
            raise TextureUrlError("纹理地址包含空白或控制字符")
    try:
        parts = urllib.parse.urlsplit(value)
    except ValueError:
        raise TextureUrlError("纹理地址无法解析")
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https"):
        raise TextureUrlError("仅支持 http/https 纹理地址")
    if parts.username is not None or parts.password is not None:
        raise TextureUrlError("纹理地址不允许包含用户名或密码")
    # 连空的 ? / # 也拒绝：纹理地址只接受严格的白名单形态。
    if "?" in value or "#" in value or parts.query or parts.fragment:
        raise TextureUrlError("纹理地址不允许携带查询参数或片段")
    try:
        port = parts.port
    except ValueError:
        raise TextureUrlError("纹理地址端口无效")
    if port is not None:
        if scheme == "http" and port != 80:
            raise TextureUrlError("纹理地址端口不在允许范围内")
        if scheme == "https" and port != 443:
            raise TextureUrlError("纹理地址端口不在允许范围内")
    host = (parts.hostname or "").lower()
    path = parts.path
    if host == "textures.minecraft.net":
        if not OFFICIAL_TEXTURE_PATH_RE.match(path):
            raise TextureUrlError(
                "官方纹理地址必须形如 https://textures.minecraft.net/texture/<64位十六进制哈希>"
            )
        return "https://textures.minecraft.net" + path
    if host == "littleskin.cn":
        if not LITTLESKIN_TEXTURE_PATH_RE.match(path):
            raise TextureUrlError(
                "LittleSkin 纹理地址必须形如 https://littleskin.cn/textures/<哈希>"
            )
        return "https://littleskin.cn" + path
    raise TextureUrlError("仅允许 textures.minecraft.net 与 littleskin.cn 的纹理地址")


# ---------------------------------------------------------------------------
# 角色查询与档案解析
# ---------------------------------------------------------------------------

def _name_lookup(source, name):
    """角色名 -> 32 位 UUID。未找到时抛 404 player_not_found。"""
    encoded = urllib.parse.quote(name, safe="")
    if source == "official":
        try:
            status, data = fetch_json(OFFICIAL_NAME_URL.format(name=encoded))
        except ApiError as exc:
            # 主接口网络异常/5xx 时，尝试官方备用名字接口；404/400/429 不重试。
            if exc.status != 502:
                raise
            status, data = fetch_json(
                OFFICIAL_NAME_FALLBACK_URL.format(name=encoded)
            )
    else:
        status, data = fetch_json(LITTLESKIN_NAME_URL.format(name=encoded))

    if status in (204, 404, 410) or data is None:
        if source == "official":
            raise ApiError(
                404,
                "player_not_found",
                "未找到该正版玩家“%s”，请检查角色名是否正确。" % name,
            )
        raise ApiError(
            404,
            "player_not_found",
            "未找到该 LittleSkin 角色“%s”，请检查角色名是否正确。" % name,
        )
    if isinstance(data, list):
        data = data[0] if data and isinstance(data[0], dict) else None
    if not isinstance(data, dict):
        raise ApiError(
            502, "upstream_bad_response", "上游返回的角色数据格式异常。"
        )
    player_id = normalize_uuid(data.get("id"))
    if not player_id:
        raise ApiError(
            502, "upstream_bad_response", "上游返回的角色数据缺少有效的 UUID。"
        )
    return player_id


def _is_valid_png(data):
    """基础 PNG 校验：8 字节魔数 + 首个块为 IHDR + 宽高非零。"""
    if not isinstance(data, (bytes, bytearray)):
        return False
    if len(data) < 24:
        return False
    if bytes(data[:8]) != PNG_SIGNATURE:
        return False
    if bytes(data[8:12]) != b"\x00\x00\x00\x0d":
        return False
    if bytes(data[12:16]) != b"IHDR":
        return False
    width = int.from_bytes(bytes(data[16:20]), "big")
    height = int.from_bytes(bytes(data[20:24]), "big")
    return width > 0 and height > 0


def _detect_model(skin, textures, root):
    """解析 metadata.model：仅当为 slim 时返回 "slim"，否则返回 None。"""
    for container in (skin, textures, root):
        if not isinstance(container, dict):
            continue
        metadata = container.get("metadata")
        if isinstance(metadata, dict):
            model = metadata.get("model")
            if isinstance(model, str) and model.strip().lower() == "slim":
                return "slim"
    return None


def profile_to_result(source, profile, fallback_name):
    """把官方/LittleSkin 的 profile JSON 规范化为统一结构。"""
    if not isinstance(profile, dict):
        raise ApiError(
            502, "upstream_bad_response", "上游返回的角色档案格式异常。"
        )
    player_id = normalize_uuid(profile.get("id"))
    if not player_id:
        raise ApiError(
            502, "upstream_bad_response", "上游返回的角色档案缺少有效的 UUID。"
        )
    raw_name = profile.get("name")
    if isinstance(raw_name, str) and raw_name.strip():
        name = raw_name.strip()
    else:
        name = fallback_name

    properties = profile.get("properties")
    textures_value = None
    if isinstance(properties, list):
        for prop in properties:
            if (
                isinstance(prop, dict)
                and prop.get("name") == "textures"
                and isinstance(prop.get("value"), str)
                and prop.get("value")
            ):
                textures_value = prop["value"]
                break
    if textures_value is None:
        raise ApiError(
            404, "skin_missing", "该角色尚未设置皮肤（档案中没有 textures 属性）。"
        )

    try:
        compact_b64 = "".join(textures_value.split())
        decoded = base64.b64decode(compact_b64, validate=True).decode("utf-8")
        texture_data = json.loads(decoded)
    except Exception:
        raise ApiError(
            502, "upstream_bad_response", "皮肤档案中的纹理数据无法解析。"
        )
    if not isinstance(texture_data, dict):
        raise ApiError(
            502, "upstream_bad_response", "皮肤档案中的纹理数据格式异常。"
        )

    textures = texture_data.get("textures")
    skin = textures.get("SKIN") if isinstance(textures, dict) else None
    if not isinstance(skin, dict):
        raise ApiError(404, "skin_missing", "该角色尚未设置皮肤。")
    raw_texture_url = skin.get("url")
    if not isinstance(raw_texture_url, str) or not raw_texture_url.strip():
        raise ApiError(404, "skin_missing", "该角色尚未设置皮肤（缺少 SKIN.url）。")
    try:
        texture_url = normalize_texture_url(raw_texture_url)
    except TextureUrlError:
        raise ApiError(
            502,
            "texture_url_not_allowed",
            "该角色的皮肤纹理地址不在允许的域名范围内，本地代理无法加载"
            "（仅支持官方 textures.minecraft.net 与 littleskin.cn）。",
        )

    model = _detect_model(skin, textures, texture_data)
    return {
        "ok": True,
        "source": source,
        "id": player_id,
        "name": name,
        "model": model,
        "textureUrl": texture_url,
    }


def _fetch_profile(source, player_id):
    if source == "official":
        url = OFFICIAL_PROFILE_URL.format(uuid=player_id)
    else:
        url = LITTLESKIN_PROFILE_URL.format(uuid=player_id)
    status, data = fetch_json(url)
    if status in (204, 404, 410) or data is None:
        if source == "official":
            raise ApiError(
                404,
                "profile_not_found",
                "未找到该正版 UUID 对应的角色档案，请检查 UUID 是否正确。",
            )
        raise ApiError(
            404,
            "profile_not_found",
            "未找到该 LittleSkin UUID 对应的角色档案，请检查 UUID 是否正确。",
        )
    return profile_to_result(source, data, player_id)


def lookup_official(raw_query):
    kind, value = classify_query(raw_query)
    if kind == "uuid":
        return _fetch_profile("official", value)
    player_id = _name_lookup("official", value)
    return _fetch_profile("official", player_id)


def lookup_littleskin(raw_query):
    kind, value = classify_query(raw_query)
    if kind == "uuid":
        return _fetch_profile("littleskin", value)
    player_id = _name_lookup("littleskin", value)
    return _fetch_profile("littleskin", player_id)


# ---------------------------------------------------------------------------
# 纹理代理
# ---------------------------------------------------------------------------

def fetch_texture(texture_url):
    """GET 白名单内的纹理地址，校验 PNG 魔数、体积与超时，返回 PNG 字节。"""
    req = urllib.request.Request(
        texture_url,
        headers=_upstream_headers("image/png,image/*;q=0.8"),
        method="GET",
    )
    try:
        with _TEXTURE_OPENER.open(req, timeout=TEXTURE_TIMEOUT) as resp:
            status = resp.status
            if status != 200:
                raise ApiError(
                    502,
                    "upstream_error",
                    "纹理服务器返回了异常状态（HTTP %d）。" % status,
                )
            length_header = resp.headers.get("Content-Length")
            if length_header:
                try:
                    if int(length_header) > MAX_TEXTURE_BYTES:
                        raise ApiError(
                            502,
                            "texture_too_large",
                            "皮肤纹理文件超过 8 MB 限制，已拒绝加载。",
                        )
                except ValueError:
                    pass
            chunks = []
            total = 0
            deadline = time.monotonic() + TEXTURE_DEADLINE
            while True:
                if time.monotonic() > deadline:
                    raise ApiError(
                        502, "upstream_timeout", "读取皮肤纹理超时，请稍后重试。"
                    )
                chunk = resp.read(READ_CHUNK)
                if not chunk:
                    break
                total += len(chunk)
                if total > MAX_TEXTURE_BYTES:
                    raise ApiError(
                        502,
                        "texture_too_large",
                        "皮肤纹理文件超过 8 MB 限制，已拒绝加载。",
                    )
                chunks.append(chunk)
            data = b"".join(chunks)
    except urllib.error.HTTPError as exc:
        status = exc.code
        if status in (301, 302, 303, 307, 308):
            _read_error_body(exc)
            raise ApiError(
                502,
                "upstream_redirect",
                "纹理地址发生跳转，出于安全考虑已拒绝跟随。",
            )
        if status in (404, 410):
            _close_http_error(exc)
            raise ApiError(
                404,
                "texture_not_found",
                "上游未找到该皮肤纹理（HTTP %d），纹理可能已失效。" % status,
            )
        if status == 429:
            retry_after = None
            try:
                retry_after = _clean_retry_after(
                    exc.headers.get("Retry-After") if exc.headers else None
                )
            except Exception:
                retry_after = None
            _read_error_body(exc)
            headers = {"Retry-After": retry_after} if retry_after else None
            raise ApiError(
                429,
                "rate_limited",
                "纹理服务器请求过于频繁（HTTP 429），请稍后重试。",
                headers=headers,
            )
        _read_error_body(exc)
        raise ApiError(
            502,
            "upstream_error",
            "纹理服务器返回异常（HTTP %d），请稍后重试。" % status,
        )
    except (socket.timeout, TimeoutError):
        raise ApiError(
            502, "upstream_timeout", "读取皮肤纹理超时，请稍后重试。"
        )
    except urllib.error.URLError as exc:
        reason = exc.reason
        if isinstance(reason, (socket.timeout, TimeoutError)) or "timed out" in str(
            reason
        ).lower():
            raise ApiError(
                502, "upstream_timeout", "连接纹理服务器超时，请稍后重试。"
            )
        raise ApiError(
            502,
            "upstream_unreachable",
            "无法连接纹理服务器，请检查网络连接或系统代理设置后重试。",
        )
    except (OSError, http.client.HTTPException):
        raise ApiError(
            502, "upstream_unreachable", "与纹理服务器的连接中断，请稍后重试。"
        )
    if not _is_valid_png(data):
        raise ApiError(
            502, "invalid_texture", "纹理服务器返回的内容不是有效的 PNG 皮肤文件。"
        )
    return data


# ---------------------------------------------------------------------------
# HTTP 处理
# ---------------------------------------------------------------------------

def _query_param(query, name):
    try:
        values = urllib.parse.parse_qs(query, keep_blank_values=True).get(name)
    except ValueError:
        return None
    if not values:
        return None
    return values[0]


class WorkshopHandler(http.server.BaseHTTPRequestHandler):
    """静态页面 + JSON API + 纹理代理。"""

    protocol_version = "HTTP/1.1"
    server_version = SERVER_ID
    sys_version = ""
    timeout = 60  # 空闲 keep-alive 连接最多保留 60 秒
    _head_only = False

    # ----- 日志 -----
    def version_string(self):
        return self.server_version

    def log_message(self, fmt, *args):
        try:
            message = fmt % args
        except Exception:
            message = " ".join(str(a) for a in args)
        # 避免畸形请求把 CR/LF 注入到控制台日志。
        message = message.replace("\r", "\\r").replace("\n", "\\n")
        try:
            sys.stderr.write(
                "[%s] %s\n" % (time.strftime("%H:%M:%S"), message)
            )
            sys.stderr.flush()
        except Exception:
            pass

    # ----- 响应工具 -----
    def _send_bytes(self, status, body, content_type, extra_headers=None, head_only=None):
        if head_only is None:
            head_only = getattr(self, "_head_only", False)
        self._response_started = True
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for key, value in extra_headers.items():
                self.send_header(key, str(value))
        self.end_headers()
        if not head_only and body:
            self.wfile.write(body)

    def _send_json(self, status, payload, extra_headers=None):
        body = json.dumps(
            payload, ensure_ascii=False, separators=(",", ":")
        ).encode("utf-8")
        self._send_bytes(
            status, body, "application/json; charset=utf-8",
            extra_headers=extra_headers,
        )

    def _json_error(self, status, code, message, extra_headers=None):
        self._send_json(
            status,
            {"ok": False, "error": message, "code": code},
            extra_headers=extra_headers,
        )

    # ----- 未知/畸形请求也返回统一 JSON 错误 -----
    def send_error(self, code, message=None, explain=None):
        self.close_connection = True
        try:
            status = int(getattr(code, "value", code))
        except Exception:
            status = 500
        if status == 501:
            status = 405
            err_code = "method_not_allowed"
            err_msg = "本服务仅支持 GET（以及 HEAD）请求。"
            extra = {"Allow": "GET, HEAD", "Connection": "close"}
        else:
            err_code = "http_error"
            err_msg = "请求无法处理（HTTP %d）。" % status
            extra = {"Connection": "close"}
        try:
            body = json.dumps(
                {"ok": False, "error": err_msg, "code": err_code},
                ensure_ascii=False,
                separators=(",", ":"),
            ).encode("utf-8")
            self._send_bytes(
                status,
                body,
                "application/json; charset=utf-8",
                extra_headers=extra,
                head_only=(getattr(self, "command", "") == "HEAD"),
            )
        except Exception:
            pass

    # ----- 路由 -----
    def _serve_page(self):
        try:
            with open(PAGE_PATH, "rb") as fp:
                data = fp.read()
        except (FileNotFoundError, IsADirectoryError):
            raise ApiError(
                404,
                "page_not_found",
                "未找到页面文件 %s（应与 server.py 位于同一目录：%s）。"
                "请确认页面文件已放置后刷新本页。" % (PAGE_FILENAME, BASE_DIR),
            )
        except OSError as exc:
            raise ApiError(
                500, "page_read_failed", "读取页面文件失败：%s" % exc
            )
        self._send_bytes(200, data, "text/html; charset=utf-8")

    def _handle_lookup(self, source, query):
        raw_q = _query_param(query, "q")
        if raw_q is None or not raw_q.strip():
            raise ApiError(
                400,
                "missing_query",
                "缺少查询参数 q：请输入角色名或 32 位 UUID。",
            )
        if source == "official":
            result = lookup_official(raw_q)
        else:
            result = lookup_littleskin(raw_q)
        self._send_json(200, result)

    def _handle_texture(self, query):
        raw_url = _query_param(query, "url")
        if raw_url is None or not raw_url.strip():
            raise ApiError(
                400,
                "missing_url",
                "缺少查询参数 url：请提供官方或 LittleSkin 的皮肤纹理地址。",
            )
        try:
            texture_url = normalize_texture_url(raw_url)
        except TextureUrlError as exc:
            raise ApiError(
                400,
                "invalid_texture_url",
                "纹理地址不合法或不在允许范围内：%s。允许的格式："
                "https://textures.minecraft.net/texture/<64位十六进制哈希>"
                " 或 https://littleskin.cn/textures/<哈希>。" % exc,
            )
        data = fetch_texture(texture_url)
        self._send_bytes(200, data, "image/png")

    def _dispatch(self):
        if len(self.path) > MAX_REQUEST_PATH:
            raise ApiError(400, "bad_request", "请求地址过长。")
        try:
            parts = urllib.parse.urlsplit(self.path)
        except ValueError:
            raise ApiError(400, "bad_request", "请求地址格式无法解析。")
        path = parts.path
        if path in ("/", "/index.html"):
            self._serve_page()
            return
        if path == "/favicon.ico":
            # 浏览器会自动请求站点图标；返回内嵌小图标，避免无意义的 404 噪音。
            self._send_bytes(200, FAVICON_ICO, "image/x-icon")
            return
        if path == "/api/health":
            self._send_json(
                200,
                {"ok": True, "app": APP_NAME, "version": APP_VERSION},
            )
            return
        if path == "/api/official/lookup":
            self._handle_lookup("official", parts.query)
            return
        if path == "/api/littleskin/lookup":
            self._handle_lookup("littleskin", parts.query)
            return
        if path == "/api/texture":
            self._handle_texture(parts.query)
            return
        if path.startswith("/api/"):
            raise ApiError(
                404,
                "not_found",
                "请求的接口不存在。可用接口：/api/health、/api/official/lookup、"
                "/api/littleskin/lookup、/api/texture。",
            )
        raise ApiError(
            404,
            "not_found",
            "页面不存在。本服务仅提供 / 与 /index.html 两个页面入口"
            "（以及站点图标 /favicon.ico），不提供目录浏览或静态文件下载。",
        )

    def do_GET(self):
        self._head_only = getattr(self, "command", "") == "HEAD"
        self._response_started = False
        try:
            self._dispatch()
        except ApiError as exc:
            try:
                self._json_error(
                    exc.status, exc.code, exc.message,
                    extra_headers=exc.headers,
                )
            except OSError:
                self.close_connection = True
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            self.close_connection = True
        except Exception:
            traceback.print_exc()
            if not getattr(self, "_response_started", False):
                try:
                    self._json_error(
                        500,
                        "internal_error",
                        "服务器内部错误，请查看启动窗口中的日志信息。",
                    )
                except Exception:
                    self.close_connection = True
            else:
                self.close_connection = True

    def do_HEAD(self):
        self.do_GET()

    def _method_not_allowed(self):
        # 可能带有未读取的请求体（如 POST），直接关闭连接，避免 keep-alive 错位。
        self.close_connection = True
        try:
            self._json_error(
                405,
                "method_not_allowed",
                "本服务仅支持 GET（以及 HEAD）请求。",
                extra_headers={"Allow": "GET, HEAD", "Connection": "close"},
            )
        except OSError:
            pass

    do_POST = _method_not_allowed
    do_PUT = _method_not_allowed
    do_DELETE = _method_not_allowed
    do_PATCH = _method_not_allowed
    do_OPTIONS = _method_not_allowed
    do_TRACE = _method_not_allowed
    do_CONNECT = _method_not_allowed


class LocalHTTPServer(http.server.ThreadingHTTPServer):
    """仅绑定 127.0.0.1 的多线程 HTTP 服务。

    Windows 上 SO_REUSEADDR 允许两个进程同时绑定同一端口，会导致“端口被占用”
    检测失效，因此 Windows 下关闭 allow_reuse_address；实测关闭后可可靠检测占用，
    且立即重启不受 TIME_WAIT 影响。
    """

    daemon_threads = True
    allow_reuse_address = os.name != "nt"
    request_queue_size = 32

    def handle_error(self, request, client_address):
        # 客户端提前断开（如刷新页面）时不必打印整段 traceback。
        exc_type = sys.exc_info()[0]
        if isinstance(exc_type, type) and issubclass(
            exc_type, (BrokenPipeError, ConnectionResetError, ConnectionAbortedError)
        ):
            return
        super().handle_error(request, client_address)


# ---------------------------------------------------------------------------
# 启动逻辑
# ---------------------------------------------------------------------------

def _configure_stdio():
    """尽量把标准输出/错误设为 UTF-8，避免 Windows 中文日志乱码。"""
    for name in ("stdout", "stderr"):
        stream = getattr(sys, name, None)
        if stream is None:
            continue
        try:
            stream.reconfigure(
                encoding="utf-8", errors="replace", line_buffering=True
            )
        except Exception:
            pass


def _port_type(value):
    try:
        port = int(value)
    except (TypeError, ValueError):
        raise argparse.ArgumentTypeError("端口必须是整数（0-65535）")
    if port < 0 or port > 65535:
        raise argparse.ArgumentTypeError("端口必须在 0 到 65535 之间")
    return port


def create_server(preferred_port):
    """绑定本地端口；非 0 端口被占用时依次向后尝试（最多 PORT_SCAN_LIMIT 个）。"""
    if preferred_port == 0:
        try:
            return LocalHTTPServer((HOST, 0), WorkshopHandler)
        except OSError as exc:
            raise StartupError(
                "无法在 127.0.0.1 上启动本地服务（系统分配端口失败）：%s" % exc
            )
    last_port = min(preferred_port + PORT_SCAN_LIMIT, 65535)
    last_error = None
    for port in range(preferred_port, last_port + 1):
        try:
            return LocalHTTPServer((HOST, port), WorkshopHandler)
        except OSError as exc:
            winerror = getattr(exc, "winerror", None)
            if exc.errno in (errno.EADDRINUSE, errno.EACCES) or winerror in (
                10048,
                10013,
            ):
                last_error = exc
                continue
            raise StartupError(
                "无法在 127.0.0.1:%d 上启动本地服务：%s" % (port, exc)
            )
    if preferred_port == last_port:
        raise StartupError(
            "端口 %d 不可用，且没有可用的后续端口。请关闭占用该端口的程序，"
            "或使用 --port 指定其他端口。\n最后错误：%s" % (last_port, last_error)
        )
    raise StartupError(
        "从 %d 到 %d 的端口均不可用（已尝试 %d 个）。请关闭占用端口的程序，"
        "或使用 --port 指定其他端口。\n最后错误：%s"
        % (
            preferred_port,
            last_port,
            last_port - preferred_port + 1,
            last_error,
        )
    )


def _build_parser():
    parser = argparse.ArgumentParser(
        prog="server.py",
        description="MC皮肤工坊本地服务：托管页面，并代理官方 / LittleSkin 皮肤查询与纹理。",
        epilog=(
            "示例：python server.py\n"
            "      python server.py --port 8899 --no-open\n"
            "      python server.py --port 0\n"
            "服务只监听 127.0.0.1；按 Ctrl+C 停止。"
        ),
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument(
        "-p",
        "--port",
        type=_port_type,
        default=DEFAULT_PORT,
        metavar="PORT",
        help="监听端口，默认 %d；0 表示由系统分配；端口被占用时自动尝试后续端口。"
        % DEFAULT_PORT,
    )
    parser.add_argument(
        "--no-open",
        action="store_true",
        help="启动后不自动打开浏览器（自动化测试或手动打开页面时使用）。",
    )
    parser.add_argument(
        "--version",
        action="version",
        version="%(prog)s " + APP_VERSION,
    )
    return parser


def _print_banner(url, requested_port, actual_port):
    print("")
    print("=" * 58)
    print("  %s · 本地服务 v%s" % (APP_NAME, APP_VERSION))
    print("=" * 58)
    if requested_port == 0:
        print("  监听端口：%d（由系统自动分配）" % actual_port)
    elif actual_port != requested_port:
        print(
            "  监听端口：%d（端口 %d 已被占用，已自动改用）"
            % (actual_port, requested_port)
        )
    else:
        print("  监听端口：%d" % actual_port)
    print("  页面地址：%s" % url)
    print("  健康检查：%sapi/health" % url)
    print("  仅监听本机回环地址 127.0.0.1，局域网内其他设备无法访问。")
    print("  按 Ctrl+C 停止服务（或直接关闭本窗口）。")
    if not os.path.isfile(PAGE_PATH):
        print("-" * 58)
        print("  [提示] 未找到页面文件 %s。" % PAGE_FILENAME)
        print("         请将 %s 放在以下目录后刷新页面：" % PAGE_FILENAME)
        print("         %s" % BASE_DIR)
    print("=" * 58)
    print("", flush=True)


def main(argv=None):
    _configure_stdio()
    parser = _build_parser()
    args = parser.parse_args(argv)

    try:
        httpd = create_server(args.port)
    except StartupError as exc:
        print("[错误] %s" % exc, file=sys.stderr, flush=True)
        return 1

    actual_port = httpd.server_address[1]
    url = "http://%s:%d/" % (HOST, actual_port)
    _print_banner(url, args.port, actual_port)

    if not args.no_open:
        try:
            opened = webbrowser.open(url, new=2, autoraise=True)
        except Exception:
            opened = False
        if opened:
            print(
                "[提示] 已请求用默认浏览器打开页面；若未自动打开，请手动访问：%s"
                % url,
                flush=True,
            )
        else:
            print(
                "[提示] 未能自动打开浏览器，请手动访问：%s" % url,
                flush=True,
            )

    print(
        "[%s] 服务已就绪，等待请求...（Ctrl+C 停止）"
        % time.strftime("%H:%M:%S"),
        flush=True,
    )
    try:
        httpd.serve_forever(poll_interval=0.25)
    except KeyboardInterrupt:
        print(
            "\n[%s] 收到停止信号，正在关闭本地服务..."
            % time.strftime("%H:%M:%S"),
            flush=True,
        )
    finally:
        try:
            httpd.server_close()
        except Exception:
            pass
    print(
        "[%s] 本地服务已停止。" % time.strftime("%H:%M:%S"), flush=True
    )
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\n[%s] 已取消启动。" % time.strftime("%H:%M:%S"), flush=True)
        sys.exit(130)
