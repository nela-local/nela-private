from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from typing import Iterable

from .xml_util import escape_xml, import_envelope, yyyymmdd


@dataclass
class LedgerSpec:
    name: str
    parent: str
    bill_wise: bool = False


@dataclass
class GroupSpec:
    name: str
    parent: str


@dataclass
class BillAllocation:
    name: str
    bill_type: str  # New Ref | Agst Ref | Advance | On Account
    amount: float


@dataclass
class EntryLeg:
    ledger: str
    amount: float
    is_deemed_positive: bool
    is_party_ledger: bool = False
    bill_allocations: list[BillAllocation] = field(default_factory=list)


@dataclass
class VoucherSpec:
    vch_type: str
    date: date
    party: str | None
    narration: str
    legs: list[EntryLeg]
    voucher_number: str
    reference: str | None = None
    entries: list[EntryLeg] = field(default_factory=list)

    def __post_init__(self) -> None:
        if self.legs and not self.entries:
            self.entries = self.legs


def tally_message(inner: str) -> str:
    return f"      <TALLYMESSAGE>\n{inner}      </TALLYMESSAGE>"


def group_xml(g: GroupSpec, action: str = "Create") -> str:
    return f"""        <GROUP Action="{action}">
          <NAME>{escape_xml(g.name)}</NAME>
          <PARENT>{escape_xml(g.parent)}</PARENT>
        </GROUP>
"""


def ledger_xml(l: LedgerSpec, action: str = "Create") -> str:
    bill = "Yes" if l.bill_wise else "No"
    return f"""        <LEDGER Action="{action}">
          <NAME>{escape_xml(l.name)}</NAME>
          <PARENT>{escape_xml(l.parent)}</PARENT>
          <ISBILLWISEON>{bill}</ISBILLWISEON>
        </LEDGER>
"""


def bill_alloc_xml(b: BillAllocation) -> str:
    return f"""            <BILLALLOCATIONS.LIST>
              <NAME>{escape_xml(b.name)}</NAME>
              <BILLTYPE>{escape_xml(b.bill_type)}</BILLTYPE>
              <AMOUNT>{b.amount:.2f}</AMOUNT>
            </BILLALLOCATIONS.LIST>
"""


def entry_xml(e: EntryLeg) -> str:
    deemed = "Yes" if e.is_deemed_positive else "No"
    party = "Yes" if e.is_party_ledger or e.bill_allocations else "No"
    bills = "".join(bill_alloc_xml(b) for b in e.bill_allocations)
    return f"""          <ALLLEDGERENTRIES.LIST>
            <LEDGERNAME>{escape_xml(e.ledger)}</LEDGERNAME>
            <ISDEEMEDPOSITIVE>{deemed}</ISDEEMEDPOSITIVE>
            <ISPARTYLEDGER>{party}</ISPARTYLEDGER>
            <AMOUNT>{e.amount:.2f}</AMOUNT>
{bills}          </ALLLEDGERENTRIES.LIST>
"""


def voucher_xml(v: VoucherSpec, action: str = "Create") -> str:
    party = (
        f"          <PARTYLEDGERNAME>{escape_xml(v.party)}</PARTYLEDGERNAME>\n"
        if v.party
        else ""
    )
    reference = (
        f"          <REFERENCE>{escape_xml(v.reference)}</REFERENCE>\n"
        if v.reference
        else ""
    )
    legs = "".join(entry_xml(e) for e in v.entries)
    ds = yyyymmdd(v.date)
    return f"""        <VOUCHER VCHTYPE="{escape_xml(v.vch_type)}" ACTION="{action}" OBJVIEW="Accounting Voucher View">
          <DATE>{ds}</DATE>
          <EFFECTIVEDATE>{ds}</EFFECTIVEDATE>
          <VCHSTATUSDATE>{ds}</VCHSTATUSDATE>
          <VOUCHERTYPENAME>{escape_xml(v.vch_type)}</VOUCHERTYPENAME>
          <VOUCHERNUMBER>{escape_xml(v.voucher_number)}</VOUCHERNUMBER>
          <PERSISTEDVIEW>Accounting Voucher View</PERSISTEDVIEW>
{party}{reference}          <NARRATION>{escape_xml(v.narration)}</NARRATION>
{legs}        </VOUCHER>
"""


def build_masters_xml(
    company: str,
    groups: Iterable[GroupSpec],
    ledgers: Iterable[LedgerSpec],
    batch_name: str = "masters",
) -> tuple[str, str]:
    """Return (filename_stem, xml). Groups then ledgers in one All Masters envelope."""
    messages: list[str] = []
    for g in groups:
        messages.append(tally_message(group_xml(g)))
    for l in ledgers:
        messages.append(tally_message(ledger_xml(l)))
    xml = import_envelope("All Masters", company, messages)
    return batch_name, xml


def build_vouchers_xml(
    company: str,
    vouchers: list[VoucherSpec],
    batch_index: int,
) -> tuple[str, str]:
    messages = [tally_message(voucher_xml(v)) for v in vouchers]
    xml = import_envelope("Vouchers", company, messages)
    return f"vouchers_{batch_index:04d}", xml


def voucher_balanced(v: VoucherSpec, tol: float = 0.02) -> bool:
    total = sum(e.amount for e in v.entries)
    return abs(total) <= tol
