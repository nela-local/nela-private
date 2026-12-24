from __future__ import annotations

import urllib.error
import urllib.request


PING_XML = """<ENVELOPE>
 <HEADER>
  <VERSION>1</VERSION>
  <TALLYREQUEST>Export</TALLYREQUEST>
  <TYPE>Collection</TYPE>
  <ID>List of Companies</ID>
 </HEADER>
 <BODY>
  <DESC>
   <STATICVARIABLES>
    <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
   </STATICVARIABLES>
  </DESC>
 </BODY>
</ENVELOPE>
"""


def post_xml(host: str, port: int, xml: str, timeout: float = 15.0) -> str:
    url = f"http://{host.strip()}:{port}/"
    req = urllib.request.Request(
        url,
        data=xml.encode("utf-8"),
        headers={
            "Content-Type": "text/xml; charset=utf-8",
            "Accept": "text/xml, application/xml, */*",
        },
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def looks_like_tally(body: str) -> bool:
    upper = body.upper()
    return (
        "<ENVELOPE" in upper
        or "<RESPONSE" in upper
        or "TALLY" in upper
        or "<STATUS>" in upper
        or "<COMPANY" in upper
    )


def tally_http_ready(host: str, port: int, timeout: float = 5.0) -> bool:
    try:
        body = post_xml(host, port, PING_XML, timeout=timeout)
        return looks_like_tally(body)
    except (urllib.error.URLError, TimeoutError, OSError):
        return False
