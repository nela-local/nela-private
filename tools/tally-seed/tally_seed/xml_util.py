from __future__ import annotations


def escape_xml(s: str) -> str:
    return (
        s.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def yyyymmdd(d) -> str:
    return d.strftime("%Y%m%d")


def display_date(d) -> str:
    # d-MMM-yyyy without zero-padded day (Tally style)
    return f"{d.day}-{d.strftime('%b')}-{d.year}"


def import_envelope(report_id: str, company: str, messages: list[str]) -> str:
    body = "\n".join(messages)
    return f"""<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Import</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>{escape_xml(report_id)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVCURRENTCOMPANY>{escape_xml(company)}</SVCURRENTCOMPANY>
      </STATICVARIABLES>
    </DESC>
    <DATA>
{body}
    </DATA>
  </BODY>
</ENVELOPE>
"""


def export_collection(collection_id: str, company: str | None = None, tdl: str = "") -> str:
    company_xml = (
        f"        <SVCURRENTCOMPANY>{escape_xml(company)}</SVCURRENTCOMPANY>\n"
        if company
        else ""
    )
    return f"""<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>{escape_xml(collection_id)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
{company_xml}      </STATICVARIABLES>
{tdl}    </DESC>
  </BODY>
</ENVELOPE>
"""


def export_data(
    report_id: str,
    company: str | None = None,
    from_date: str | None = None,
    to_date: str | None = None,
    tdl: str = "",
) -> str:
    parts = ["        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>\n"]
    if company:
        parts.append(f"        <SVCURRENTCOMPANY>{escape_xml(company)}</SVCURRENTCOMPANY>\n")
    if from_date:
        parts.append(f"        <SVFROMDATE>{escape_xml(from_date)}</SVFROMDATE>\n")
    if to_date:
        parts.append(f"        <SVTODATE>{escape_xml(to_date)}</SVTODATE>\n")
    vars_block = "".join(parts)
    return f"""<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>{escape_xml(report_id)}</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
{vars_block}      </STATICVARIABLES>
{tdl}    </DESC>
  </BODY>
</ENVELOPE>
"""


def nela_ledgers_tdl(child_of: str) -> str:
    return f"""      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="NELA Ledgers" ISMODIFY="No">
            <TYPE>Ledger</TYPE>
            <CHILDOF>{escape_xml(child_of)}</CHILDOF>
            <NATIVEMETHOD>Name</NATIVEMETHOD>
            <NATIVEMETHOD>Parent</NATIVEMETHOD>
            <NATIVEMETHOD>ClosingBalance</NATIVEMETHOD>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
"""


def response_status_ok(xml: str) -> bool:
    upper = xml.upper()
    if "<STATUS>0</STATUS>" in upper:
        return False
    if "<STATUS>1</STATUS>" in upper:
        return True
    return "<ENVELOPE" in upper


def extract_lineerror(xml: str) -> str | None:
    lower = xml.lower()
    key = "<lineerror>"
    i = lower.find(key)
    if i < 0:
        return None
    start = i + len(key)
    end = lower.find("</lineerror>", start)
    if end < 0:
        return None
    return xml[start:end].strip() or None
