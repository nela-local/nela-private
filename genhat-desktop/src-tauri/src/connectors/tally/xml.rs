//! Build Export-only Tally XML envelopes (never Import).

pub fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// Normalize user/LLM dates into a form Tally accepts (prefer `YYYYMMDD`).
pub fn normalize_tally_date(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    // Already YYYYMMDD
    if s.len() == 8 && s.chars().all(|c| c.is_ascii_digit()) {
        return Some(s.to_string());
    }
    // YYYY-MM-DD or YYYY/MM/DD
    let compact: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
    if compact.len() == 8 {
        return Some(compact);
    }
    // d-MMM-yyyy / dd-MMM-yyyy (e.g. 1-Jun-2010)
    let parts: Vec<&str> = s.split(['-', '/', ' ']).filter(|p| !p.is_empty()).collect();
    if parts.len() == 3 {
        let day = parts[0].parse::<u32>().ok()?;
        let month = month_from_token(parts[1])?;
        let year = parts[2].parse::<u32>().ok()?;
        if (1..=31).contains(&day) && (1..=12).contains(&month) && year >= 1900 {
            return Some(format!("{year:04}{month:02}{day:02}"));
        }
    }
    // Pass through — Tally may still understand it.
    Some(s.to_string())
}

/// Tally Day Book often prefers `d-MMM-yyyy` over bare YYYYMMDD.
pub fn tally_display_date(raw: &str) -> Option<String> {
    let yyyymmdd = normalize_tally_date(raw)?;
    if yyyymmdd.len() != 8 || !yyyymmdd.chars().all(|c| c.is_ascii_digit()) {
        return Some(yyyymmdd);
    }
    let year: u32 = yyyymmdd[0..4].parse().ok()?;
    let month: u32 = yyyymmdd[4..6].parse().ok()?;
    let day: u32 = yyyymmdd[6..8].parse().ok()?;
    let mon = match month {
        1 => "Jan",
        2 => "Feb",
        3 => "Mar",
        4 => "Apr",
        5 => "May",
        6 => "Jun",
        7 => "Jul",
        8 => "Aug",
        9 => "Sep",
        10 => "Oct",
        11 => "Nov",
        12 => "Dec",
        _ => return None,
    };
    Some(format!("{day}-{mon}-{year}"))
}

fn month_from_token(tok: &str) -> Option<u32> {
    let t = tok.to_ascii_lowercase();
    let n = match t.as_str() {
        "1" | "01" | "jan" | "january" => 1,
        "2" | "02" | "feb" | "february" => 2,
        "3" | "03" | "mar" | "march" => 3,
        "4" | "04" | "apr" | "april" => 4,
        "5" | "05" | "may" => 5,
        "6" | "06" | "jun" | "june" => 6,
        "7" | "07" | "jul" | "july" => 7,
        "8" | "08" | "aug" | "august" => 8,
        "9" | "09" | "sep" | "sept" | "september" => 9,
        "10" | "oct" | "october" => 10,
        "11" | "nov" | "november" => 11,
        "12" | "dec" | "december" => 12,
        _ => return None,
    };
    Some(n)
}

fn static_vars(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    extra: &str,
) -> String {
    static_vars_with_date_style(company, from, to, extra, false)
}

fn static_vars_with_date_style(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    extra: &str,
    display_dates: bool,
) -> String {
    let mut parts = String::from(
        r#"<STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
"#,
    );
    if let Some(c) = company.filter(|s| !s.is_empty()) {
        parts.push_str(&format!(
            "        <SVCURRENTCOMPANY>{}</SVCURRENTCOMPANY>\n",
            escape_xml(c)
        ));
    }
    let fmt = |raw: &str| -> Option<String> {
        if display_dates {
            tally_display_date(raw)
        } else {
            normalize_tally_date(raw)
        }
    };
    if let Some(f) = from.and_then(fmt) {
        parts.push_str(&format!(
            "        <SVFROMDATE>{}</SVFROMDATE>\n",
            escape_xml(&f)
        ));
    }
    if let Some(t) = to.and_then(fmt) {
        parts.push_str(&format!("        <SVTODATE>{}</SVTODATE>\n", escape_xml(&t)));
    }
    parts.push_str(extra);
    parts.push_str("      </STATICVARIABLES>\n");
    parts
}

/// List companies known to this Tally instance (gateway must be on).
pub fn build_list_companies_export() -> String {
    format!(
        r#"<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>List of Companies</ID>
  </HEADER>
  <BODY>
    <DESC>
{vars}    </DESC>
  </BODY>
</ENVELOPE>
"#,
        vars = static_vars(None, None, None, ""),
    )
}

/// The company currently open in Tally, not every company in the data folder.
/// Uses the same inline-collection shape as the day book export. No `SVCURRENTCOMPANY`,
/// so a saved name cannot pin the previous company.
pub fn build_active_company_export() -> String {
    r#"<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>NELA Active Company</ID>
  </HEADER>
  <BODY>
    <DESC>
      <STATICVARIABLES>
        <SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>
      </STATICVARIABLES>
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="NELA Active Company" ISMODIFY="No">
            <TYPE>Company</TYPE>
            <FILTER>NELAActiveCo</FILTER>
            <NATIVEMETHOD>Name</NATIVEMETHOD>
          </COLLECTION>
          <SYSTEM TYPE="Formulae" NAME="NELAActiveCo">$Name = $$CurrentCompany</SYSTEM>
        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>
"#
    .to_string()
}

/// Minimal export to verify HTTP + company context.
pub fn build_ping_export(company: Option<&str>) -> String {
    // List of Ledgers with a tiny fetch — works when a company is loaded.
    build_list_ledgers_export(company, None)
}

pub fn build_list_ledgers_export(company: Option<&str>, child_of: Option<&str>) -> String {
    let mut tdl = String::new();
    let filter = if let Some(parent) = child_of.filter(|s| !s.is_empty()) {
        format!(
            r#"
      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="NELA Ledgers" ISMODIFY="No">
            <TYPE>Ledger</TYPE>
            <CHILDOF>{}</CHILDOF>
            <BELONGSTO>Yes</BELONGSTO>
            <NATIVEMETHOD>Name</NATIVEMETHOD>
            <NATIVEMETHOD>Parent</NATIVEMETHOD>
            <NATIVEMETHOD>ClosingBalance</NATIVEMETHOD>
          </COLLECTION>
        </TDLMESSAGE>
      </TDL>
"#,
            escape_xml(parent)
        )
    } else {
        String::new()
    };

    let id = if child_of.filter(|s| !s.is_empty()).is_some() {
        "NELA Ledgers"
    } else {
        "List of Ledgers"
    };

    if !filter.is_empty() {
        tdl = filter;
    }

    format!(
        r#"<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>{id}</ID>
  </HEADER>
  <BODY>
    <DESC>
{vars}{tdl}    </DESC>
  </BODY>
</ENVELOPE>
"#,
        id = id,
        vars = static_vars(company, None, None, ""),
        tdl = tdl,
    )
}

pub fn build_trial_balance_export(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> String {
    build_named_data_report("Trial Balance", company, from, to, false)
}

/// Balance Sheet Data export. Catalog ID is `Balance Sheet`.
pub fn build_balance_sheet_export(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> String {
    build_named_data_report("Balance Sheet", company, from, to, true)
}

/// Profit and Loss Data export. Catalog ID is `Profit and Loss`.
pub fn build_profit_and_loss_export(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> String {
    build_named_data_report("Profit and Loss", company, from, to, true)
}

fn build_named_data_report(
    report_id: &str,
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    explode: bool,
) -> String {
    let extra = if explode {
        "        <EXPLODEFLAG>Yes</EXPLODEFLAG>\n"
    } else {
        ""
    };
    format!(
        r#"<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>{id}</ID>
  </HEADER>
  <BODY>
    <DESC>
{vars}    </DESC>
  </BODY>
</ENVELOPE>
"#,
        id = escape_xml(report_id),
        vars = static_vars_with_date_style(company, from, to, extra, true),
    )
}

/// Export chart-of-accounts groups (hierarchy for outstanding fallbacks).
pub fn build_list_groups_export(company: Option<&str>) -> String {
    format!(
        r#"<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>List of Groups</ID>
  </HEADER>
  <BODY>
    <DESC>
{vars}    </DESC>
  </BODY>
</ENVELOPE>
"#,
        vars = static_vars(company, None, None, ""),
    )
}

/// Bill-wise receivables / payables report (optional; company must use bill-wise).
pub fn build_bills_export(
    report_id: &str,
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> String {
    format!(
        r#"<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Data</TYPE>
    <ID>{id}</ID>
  </HEADER>
  <BODY>
    <DESC>
{vars}    </DESC>
  </BODY>
</ENVELOPE>
"#,
        id = escape_xml(report_id),
        vars = static_vars_with_date_style(company, from, to, "", true),
    )
}

/// Export vouchers for a period.
///
/// Built-in `Day Book` (TYPE=Data) ignores `SVFROMDATE`/`SVTODATE` on many TallyPrime
/// builds and only returns the company current-date vouchers. A voucher `Collection`
/// returns the full set; voucher-type can be narrowed server-side (`$VoucherTypeName`),
/// but date filters on `$Date` are unreliable — callers must filter dates client-side.
pub fn build_daybook_export(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    voucher_type: Option<&str>,
) -> String {
    build_voucher_collection_export(company, from, to, voucher_type, true)
}

/// Sales totals / projection need date, party, amount, and ledger names so
/// export vs domestic invoices can be split. Full ledger-leg dumps are too large.
pub fn build_sales_export(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> String {
    build_voucher_collection_export_with_fetch(
        company,
        from,
        to,
        Some("Sales"),
        "Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Amount, AllLedgerEntries.LedgerName, AllLedgerEntries.Amount",
    )
}

fn build_voucher_collection_export(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    voucher_type: Option<&str>,
    include_ledger_entries: bool,
) -> String {
    let fetch = if include_ledger_entries {
        "Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Narration, Amount, AllLedgerEntries"
    } else {
        "Date, VoucherTypeName, VoucherNumber, PartyLedgerName, Amount"
    };
    build_voucher_collection_export_with_fetch(company, from, to, voucher_type, fetch)
}

fn build_voucher_collection_export_with_fetch(
    company: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
    voucher_type: Option<&str>,
    fetch: &str,
) -> String {
    // Keep period vars for diagnostics / future Tally builds; do not rely on them.
    let _ = (from, to);
    let (filter_xml, formula_xml) = match voucher_type.map(str::trim).filter(|s| !s.is_empty()) {
        Some(vt) => (
            "        <FILTER>NELAVchTypeFilter</FILTER>\n".to_string(),
            format!(
                r#"      <SYSTEM TYPE="Formulae" NAME="NELAVchTypeFilter">$VoucherTypeName = "{vt}"</SYSTEM>
"#,
                vt = escape_xml(vt)
            ),
        ),
        None => (String::new(), String::new()),
    };

    format!(
        r#"<ENVELOPE>
  <HEADER>
    <VERSION>1</VERSION>
    <TALLYREQUEST>Export</TALLYREQUEST>
    <TYPE>Collection</TYPE>
    <ID>NELA DayBook</ID>
  </HEADER>
  <BODY>
    <DESC>
{vars}      <TDL>
        <TDLMESSAGE>
          <COLLECTION NAME="NELA DayBook" ISMODIFY="No">
            <TYPE>Voucher</TYPE>
            <FETCH>{fetch}</FETCH>
{filter}          </COLLECTION>
{formula}        </TDLMESSAGE>
      </TDL>
    </DESC>
  </BODY>
</ENVELOPE>
"#,
        vars = static_vars(company, None, None, ""),
        fetch = fetch,
        filter = filter_xml,
        formula = formula_xml,
    )
}
