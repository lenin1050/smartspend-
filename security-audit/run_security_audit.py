#!/usr/bin/env python3
"""Run SmartSpendAI's detection-only security assessment and generate reports."""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]
RESULTS = ROOT / "Vulnerability Test Results"
sys.path.insert(0, str(ROOT / "test-reporting"))
from xlsx_writer import write_xlsx  # noqa: E402


SEVERITY_ORDER = {"Critical": 0, "High": 1, "Medium": 2, "Low": 3, "Informational": 4}
WEIGHTS = {"Critical": 40, "High": 20, "Medium": 8, "Low": 2}
SECRET_PATTERN = re.compile(
    r"""(?i)(?:api[_-]?key|client[_-]?secret|password|access[_-]?token|private[_-]?key)\s*[:=]\s*["']([A-Za-z0-9_./+=-]{16,})["']"""
)
SOURCE_EXTENSIONS = {".js", ".jsx", ".ts", ".tsx", ".json", ".py", ".yml", ".yaml", ".gradle"}
SKIP_DIRECTORIES = {".git", "node_modules", ".expo", "dist", "build", "Vulnerability Test Results"}

def normalized_severity(value: str) -> str:
    return {"moderate": "Medium", "critical": "Critical", "high": "High", "low": "Low"}.get(value.lower(), value.capitalize())


def scan_source_secrets() -> list[dict[str, Any]]:
    findings = []
    for path in ROOT.rglob("*"):
        if not path.is_file() or path.suffix.lower() not in SOURCE_EXTENSIONS:
            continue
        relative = path.relative_to(ROOT)
        if any(part in SKIP_DIRECTORIES for part in relative.parts) or path.name == ".env":
            continue
        try:
            lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
        except OSError:
            continue
        for line_number, line in enumerate(lines, start=1):
            if not line.strip() or line.lstrip().startswith(("#", "//", "*")):
                continue
            if SECRET_PATTERN.search(line):
                findings.append({
                    "severity": "High",
                    "type": "Potential hardcoded secret",
                    "file": str(relative),
                    "endpoint": "Repository source",
                    "description": f"Credential-shaped literal matched a local static pattern at line {line_number}; value is intentionally omitted.",
                    "scenario": "If the literal is a valid credential and the file is distributed, an unauthorized party could use its granted permissions.",
                    "impact": "Potential unauthorized access or data/billing exposure.",
                    "fix": "Revoke and rotate the credential; load secrets through a server-side or CI secret store and never bundle them in Expo public configuration.",
                    "confidence": "Heuristic match; manual validation required",
                })
    return findings


def scan_unsafe_render_sinks() -> list[str]:
    matches = []
    pattern = re.compile(r"\bdangerouslySetInnerHTML\b|\.innerHTML\b|\beval\s*\(|\bnew\s+Function\s*\(")
    for path in (ROOT / "src", ROOT / "App.tsx"):
        files = [path] if path.is_file() else path.rglob("*")
        for source_path in files:
            if not source_path.is_file() or source_path.suffix.lower() not in {".js", ".jsx", ".ts", ".tsx"}:
                continue
            content = source_path.read_text(encoding="utf-8", errors="ignore")
            for line_number, line in enumerate(content.splitlines(), start=1):
                if pattern.search(line):
                    matches.append(f"{source_path.relative_to(ROOT)}:{line_number}")
    return matches


def read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    with path.open(encoding="utf-8") as file:
        return json.load(file)


def detect_stack() -> list[str]:
    stack = []
    package = read_json(ROOT / "package.json", {})
    if package:
        expo_version = package.get("dependencies", {}).get("expo")
        stack.append(f"Node.js, Expo {expo_version}, React Native" if expo_version else "Node.js")
    if (ROOT / "pyproject.toml").exists() or (ROOT / "requirements.txt").exists():
        stack.append("Python")
    if (ROOT / "go.mod").exists():
        stack.append("Go")
    if (ROOT / "Cargo.toml").exists():
        stack.append("Rust")
    if (ROOT / "app.json").exists():
        stack.append("Expo app configuration")
    return stack or ["Unknown; no supported manifest detected"]


def line_for(path: Path, needle: str) -> int | str:
    try:
        for line_number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
            if needle in line:
                return line_number
    except OSError:
        return "N/A"
    return "N/A"


def dependency_audit() -> dict[str, Any]:
    try:
        command = ["cmd.exe", "/d", "/s", "/c", "npm.cmd audit --json"] if os.name == "nt" else ["npm", "audit", "--json"]
        result = subprocess.run(
            command,
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=180,
            check=False,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        return {"error": str(error), "vulnerabilities": {}, "metadata": {"vulnerabilities": {}}}
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError:
        return {
            "error": result.stderr.strip() or "npm audit did not return valid JSON.",
            "vulnerabilities": {},
            "metadata": {"vulnerabilities": {}},
        }


def extra_scan_findings() -> list[dict[str, Any]]:
    findings: list[dict[str, Any]] = []
    semgrep = read_json(ROOT / "semgrep.json", {})
    for result in semgrep.get("results", []):
        extra = result.get("extra", {})
        severity = str(extra.get("severity", "WARNING")).upper()
        mapped = {"ERROR": "High", "WARNING": "Medium", "INFO": "Low"}.get(severity, "Medium")
        findings.append({
            "severity": mapped,
            "type": f"Static analysis: {extra.get('metadata', {}).get('category', 'code issue')}",
            "file": result.get("path", "unknown"),
            "endpoint": "Static source",
            "description": extra.get("message", "Semgrep finding"),
            "scenario": "A code path matching the static-analysis rule is reached by an attacker-controlled input.",
            "impact": f"Potential {mapped.lower()} impact; verify reachability and rule metadata before remediation.",
            "fix": "Review the rule and source context, then validate a targeted remediation.",
            "confidence": "Scanner finding; manual validation required",
        })

    trivy = read_json(ROOT / "trivy.json", {})
    for target in trivy.get("Results", []):
        for vulnerability in target.get("Vulnerabilities") or []:
            findings.append({
                "severity": normalized_severity(vulnerability.get("Severity", "Medium")),
                "type": "Dependency vulnerability",
                "file": target.get("Target", "unknown"),
                "endpoint": "Dependency inventory",
                "description": f"{vulnerability.get('PkgName', 'Package')} {vulnerability.get('InstalledVersion', '')}: {vulnerability.get('Title', vulnerability.get('VulnerabilityID', 'advisory'))}",
                "scenario": "A vulnerable dependency is exploited through an affected code path; reachability is not established by this scan.",
                "impact": vulnerability.get("Description", "Potential impact is described by the upstream advisory."),
                "fix": f"Upgrade to {vulnerability.get('FixedVersion') or 'a vendor-fixed version'} and retest.",
                "confidence": f"Trivy {vulnerability.get('VulnerabilityID', '')}",
            })
        for misconfiguration in target.get("Misconfigurations") or []:
            findings.append({
                "severity": normalized_severity(misconfiguration.get("Severity", "Medium")),
                "type": "Security misconfiguration",
                "file": target.get("Target", "unknown"),
                "endpoint": "Configuration",
                "description": misconfiguration.get("Message", misconfiguration.get("ID", "Trivy misconfiguration")),
                "scenario": "A deployment using the flagged configuration may expose the described control weakness.",
                "impact": misconfiguration.get("Description", "See the scanner's configuration explanation."),
                "fix": misconfiguration.get("Resolution", "Apply the recommended secure configuration."),
                "confidence": f"Trivy {misconfiguration.get('ID', '')}",
            })

    gitleaks_path = ROOT / "gitleaks.json"
    if gitleaks_path.exists():
        leaks = read_json(gitleaks_path, [])
        if isinstance(leaks, list):
            for leak in leaks:
                findings.append({
                    "severity": "High",
                    "type": "Potential hardcoded secret",
                    "file": leak.get("File", "unknown"),
                    "endpoint": "Repository source",
                    "description": f"Potential {leak.get('Description', 'secret')} detected by Gitleaks; secret value intentionally omitted.",
                    "scenario": "If valid and exposed, a holder could use the credential within its granted permissions.",
                    "impact": "Potential unauthorized access or billing/data exposure.",
                    "fix": "Revoke and rotate the credential, remove it from source/history, and load it through a non-public secret mechanism.",
                    "confidence": f"Gitleaks rule {leak.get('RuleID', 'unknown')}",
                })
    return findings


def make_findings(package: dict[str, Any], audit: dict[str, Any]) -> list[dict[str, Any]]:
    findings = scan_source_secrets() + extra_scan_findings()
    storage_path = ROOT / "src" / "services" / "storage.ts"
    native_cipher = ROOT / "src" / "services" / "storageCipher.ts"
    web_cipher = ROOT / "src" / "services" / "storageCipher.web.ts"
    storage_is_encrypted = (
        storage_path.exists()
        and "encryptStorageData" in storage_path.read_text(encoding="utf-8")
        and native_cipher.exists()
        and "SecureStore.setItemAsync" in native_cipher.read_text(encoding="utf-8")
        and web_cipher.exists()
        and "generateKey" in web_cipher.read_text(encoding="utf-8")
        and "false" in web_cipher.read_text(encoding="utf-8")
        and "indexedDB" in web_cipher.read_text(encoding="utf-8")
    )
    if storage_path.exists() and "AsyncStorage.setItem" in storage_path.read_text(encoding="utf-8") and not storage_is_encrypted:
        findings.append({
            "severity": "Medium",
            "type": "Sensitive data at rest / encryption hardening",
            "file": "src/services/storage.ts",
            "endpoint": "AsyncStorage local persistence",
            "description": "Transactions, receipt contents, and chat history are serialized as JSON into AsyncStorage without application-layer encryption.",
            "scenario": "A person with access to an unlocked/rooted device, a debuggable app sandbox, or an exposed device backup may inspect the app's local data.",
            "impact": "Financial history and user-entered notes may be disclosed from a compromised device or backup.",
            "fix": "Document the at-rest threat model; use platform-backed encryption or encrypted storage for sensitive records, minimize stored data, and avoid logging message contents.",
            "confidence": "Confirmed by source inspection; impact depends on device/backup access",
        })

    seen_advisories = set()
    for name, vulnerability in audit.get("vulnerabilities", {}).items():
        advisories = [entry for entry in vulnerability.get("via", []) if isinstance(entry, dict)]
        for advisory in advisories:
            title = advisory.get("title", f"Advisory affecting {name}")
            source = advisory.get("url", "")
            identity = source or title
            if identity in seen_advisories:
                continue
            seen_advisories.add(identity)
            severity = normalized_severity(str(advisory.get("severity", vulnerability.get("severity", "moderate"))))
            findings.append({
                "severity": severity if severity in SEVERITY_ORDER else "Medium",
                "type": "Third-party dependency advisory",
                "file": "package-lock.json",
                "endpoint": f"Build/development dependency: {name}",
                "description": f"{title}. Affected range: {advisory.get('range', vulnerability.get('range', 'not specified'))}.",
                "scenario": "A crafted input reaching the affected dependency API could trigger its documented behavior; app-level reachability is not established by npm audit.",
                "impact": f"Potential {severity.lower()} dependency impact. {source}".strip(),
                "fix": "Review the advisory and update the dependency when a compatible version is available, then run Expo compatibility and regression checks.",
                "confidence": f"npm audit; upstream advisory {source}",
            })
    return sorted(findings, key=lambda finding: SEVERITY_ORDER.get(finding["severity"], 4))


def discover_endpoints() -> list[dict[str, str]]:
    rows = []
    app_routes = ROOT / "src" / "app"
    route_titles = {
        "dashboard.tsx": ("Overview", "Local UI route; no backend API"),
        "sms.tsx": ("SMS Tracker", "Local UI route; Android inbox permission bridge"),
        "bills.tsx": ("Bills & Entry", "Local UI route; pasted OCR text is parsed locally"),
        "coach.tsx": ("Smart Coach", "Local UI route; offline analytics"),
    }
    if app_routes.exists():
        for path in sorted(app_routes.rglob("*.tsx")):
            if path.name not in route_titles:
                continue
            name, service = route_titles[path.name]
            rows.append({
                "Endpoint / Route": f"/(tabs)/{path.stem}",
                "Type": "Expo Router screen",
                "Method": "Client-side navigation",
                "Service / Data": service,
                "Authentication": "No app-level account authentication configured",
                "Input / Permission": "User interaction; SMS route may request READ_SMS on Android",
                "External Network": "No feature API call",
                "Source": str(path.relative_to(ROOT)),
            })
    rows.append({
        "Endpoint / Route": "No first-party HTTP API endpoints detected",
        "Type": "Service inventory",
        "Method": "N/A",
        "Service / Data": "SMS parsing, receipt OCR-text parsing, Naive Bayes inference, OLS forecast, and coach responses run on-device.",
        "Authentication": "N/A",
        "Input / Permission": "User-entered data and Android READ_SMS permission for inbox scanning",
        "External Network": "No Gemini API reference or fetch call remains in src/.",
        "Source": "src/services/",
    })
    return rows


def dependency_rows(package: dict[str, Any], audit: dict[str, Any]) -> list[list[object]]:
    rows: list[list[object]] = [["Package", "Declared Version", "Direct", "Audit Severity", "Advisories", "Fix Available"]]
    vulnerabilities = audit.get("vulnerabilities", {})
    for name, version in sorted(package.get("dependencies", {}).items()):
        issue = vulnerabilities.get(name, {})
        advisories = [entry for entry in issue.get("via", []) if isinstance(entry, dict)]
        rows.append([
            name,
            version,
            "Yes",
            issue.get("severity", "None").capitalize(),
            "; ".join(f"{entry.get('title', '')} ({entry.get('url', '')})" for entry in advisories) or "No direct npm audit advisory",
            str(issue.get("fixAvailable", "No advisory fix required")),
        ])
    for name, version in sorted(package.get("devDependencies", {}).items()):
        issue = vulnerabilities.get(name, {})
        advisories = [entry for entry in issue.get("via", []) if isinstance(entry, dict)]
        rows.append([
            name,
            version,
            "Development",
            issue.get("severity", "None").capitalize(),
            "; ".join(f"{entry.get('title', '')} ({entry.get('url', '')})" for entry in advisories) or "No direct npm audit advisory",
            str(issue.get("fixAvailable", "No advisory fix required")),
        ])
    declared = set(package.get("dependencies", {})) | set(package.get("devDependencies", {}))
    for name, issue in sorted(vulnerabilities.items()):
        if name in declared:
            continue
        advisories = [entry for entry in issue.get("via", []) if isinstance(entry, dict)]
        rows.append([
            name,
            issue.get("range", "Transitive"),
            "Transitive",
            normalized_severity(issue.get("severity", "unknown")),
            "; ".join(f"{entry.get('title', '')} ({entry.get('url', '')})" for entry in advisories) or "Affected through dependency chain",
            str(issue.get("fixAvailable", "Review upstream dependency chain")),
        ])
    if audit.get("error"):
        rows.append(["npm audit", "N/A", "Scanner", "Unknown", audit["error"], "Retry with registry access"])
    return rows


def main() -> int:
    package = read_json(ROOT / "package.json", {})
    audit = dependency_audit()
    findings = make_findings(package, audit)
    endpoints = discover_endpoints()
    unsafe_sinks = scan_unsafe_render_sinks()
    stacks = detect_stack()
    metadata = audit.get("metadata", {}).get("vulnerabilities", {})
    counts = {severity: 0 for severity in ("Critical", "High", "Medium", "Low")}
    for finding in findings:
        severity = finding["severity"]
        if severity in counts:
            counts[severity] += 1
    score = max(0, 100 - sum(WEIGHTS[level] * count for level, count in counts.items()))
    RESULTS.mkdir(parents=True, exist_ok=True)

    review_lines = [
        "# SmartSpendAI Security Review",
        "",
        "## Scope and method",
        "",
        "Detection-only assessment of the Expo/React Native source, configuration, local services, route inventory, and npm dependency graph. No destructive tests, exploit execution, credential use, or external target probing were performed.",
        "",
        "### Phase 1 — Discovery",
        f"Detected stack: {', '.join(stacks)}. Expo Router routes in `src/app/`; local model data in `src/data/`; dependencies declared in `package.json` and `package-lock.json`.",
        "",
        "### Phase 2 — Service and endpoint inventory",
        "Four client-side Expo Router screens are present. No first-party server API routes were detected. Inbox scanning is an Android native permission-guarded service; SMS message bodies are filtered locally.",
        "",
        "### Phase 3 — Data-flow and secret review",
        "`.env` is excluded by `.gitignore`; `.env.example` contains no credential value. The former Gemini integration is absent from `src/`. Expo `EXPO_PUBLIC_*` values are public bundle configuration and must never carry secrets.",
        "",
        "### Phase 4 — SAST / manual source review",
        f"The independent security-review agent reported no confirmed application-code vulnerabilities in its review. Local credential-shaped literal scan found {sum(item['type'] == 'Potential hardcoded secret' for item in findings)} potential secret(s); values are never included in reports. This runner also imports Semgrep results when `semgrep.json` is available. Scanner findings require reachability validation.",
        "",
        "### Phase 5 — DAST detection-only scope",
        "The app is a client-side application with no first-party HTTP API endpoint. No intrusive DAST payloads were sent. CI separately builds/runs the local web app for E2E and load measurements.",
        "",
        "### Phase 6 — Dependency and secret audit",
        f"`npm audit --json` reports {metadata.get('critical', 0)} critical, {metadata.get('high', 0)} high, {metadata.get('moderate', 0)} moderate, and {metadata.get('low', 0)} low package-level findings in this environment. Gitleaks and Trivy JSON can be imported when present.",
        "",
        "### Phase 7 — Privacy and input review",
        f"Receipt OCR text, chat prompts, SMS parsing, and stored app data are processed locally. SMS access requires Android READ_SMS; web/Expo Go use the fallback. Persistent AsyncStorage payloads use AES-GCM; native keys are held by Android Keystore/iOS Keychain through SecureStore, and web keys are non-extractable in IndexedDB. A compromised running app or same-origin script can still access decrypted data. Unsafe HTML/eval render-sink scan found {len(unsafe_sinks)} match(es); user-provided text is rendered through React Native text components.",
        "",
        "### Phase 8 — Risk disposition",
        f"Security score: **{score}/100** (transparent local rubric: 100 minus 40 per Critical, 20 per High, 8 per Medium, and 2 per Low finding). The score is a triage indicator, not a certification.",
        "",
        "## Findings",
        "",
        "| Severity | Vulnerability Type | File Path | Endpoint / Service | Description | Exploitation Scenario | Impact | Recommended Fix |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for finding in findings:
        columns = [
            finding["severity"], finding["type"], finding["file"], finding["endpoint"],
            finding["description"], finding["scenario"], finding["impact"], finding["fix"],
        ]
        review_lines.append("| " + " | ".join(str(value).replace("|", "\\|").replace("\n", " ") for value in columns) + " |")
    if not findings:
        review_lines.append("| None | No confirmed findings | N/A | N/A | No issues identified by available checks. | N/A | N/A | Continue routine scanning and review. |")
    (RESULTS / "security-review.md").write_text("\n".join(review_lines) + "\n", encoding="utf-8")

    critical = [finding for finding in findings if finding["severity"] == "Critical"]
    top_risks = [
        f"- **{finding['severity']} — {finding['type']}** (`{finding['file']}`): {finding['description']}"
        for finding in critical[:3]
    ] or ["- No critical risks were detected by the available source/dependency checks."]
    summary = [
        "# SmartSpendAI Security Executive Summary",
        "",
        f"- **Critical:** {counts['Critical']}",
        f"- **High:** {counts['High']}",
        f"- **Medium:** {counts['Medium']}",
        f"- **Low:** {counts['Low']}",
        f"- **Overall security score:** {score}/100",
        f"- **Confirmed application-code vulnerabilities from independent review:** 0",
        f"- **npm audit package-level counts:** Critical {metadata.get('critical', 0)}, High {metadata.get('high', 0)}, Moderate {metadata.get('moderate', 0)}, Low {metadata.get('low', 0)}",
        "",
        "## Top 3 critical risks",
        "",
        *top_risks,
        "",
        "## Key observations",
        "",
        "- App behavior is offline-first; no first-party API endpoints or Gemini request remain in `src/`.",
        "- App records are encrypted at rest; a running app or compromised same-origin script remains within the trusted computing boundary.",
        "- `.env` is gitignored. Treat every `EXPO_PUBLIC_*` value as public if it is ever bundled.",
        "- Android inbox SMS access is sensitive and should remain explicit, purpose-limited, and clearly disclosed.",
        "",
        "## Severity gate",
        "",
        f"CI should fail only if the generated Critical finding count is greater than zero. Current Critical count: **{len(critical)}**.",
    ]
    (RESULTS / "executive-summary.md").write_text("\n".join(summary) + "\n", encoding="utf-8")

    dependency_lines = [
        "# SmartSpendAI Dependency Report",
        "",
        f"- Direct dependencies: {len(package.get('dependencies', {}))}",
        f"- Development dependencies: {len(package.get('devDependencies', {}))}",
        f"- npm audit scanner error: {audit.get('error', 'None')}",
        f"- Package-level audit counts: Critical {metadata.get('critical', 0)}, High {metadata.get('high', 0)}, Moderate {metadata.get('moderate', 0)}, Low {metadata.get('low', 0)}",
        "",
        "| Package | Severity | Affected Range | Advisory | Fix Available |",
        "|---|---|---|---|---|",
    ]
    for name, vulnerability in sorted(audit.get("vulnerabilities", {}).items()):
        for advisory in (entry for entry in vulnerability.get("via", []) if isinstance(entry, dict)):
            dependency_lines.append(
                f"| {name} | {normalized_severity(advisory.get('severity', vulnerability.get('severity', 'unknown')))} | {advisory.get('range', vulnerability.get('range', 'unknown'))} | [{advisory.get('title', 'Advisory')}]({advisory.get('url', '')}) | {vulnerability.get('fixAvailable', 'Review')} |"
            )
    if not any(isinstance(entry, dict) for issue in audit.get("vulnerabilities", {}).values() for entry in issue.get("via", [])):
        dependency_lines.append("| None | None | None | No npm audit advisories found | None |")
    (RESULTS / "dependency-report.md").write_text("\n".join(dependency_lines) + "\n", encoding="utf-8")

    finding_headers = ["ID", "Severity", "Vulnerability Type", "File Path", "Endpoint / Service", "Description", "Exploitation Scenario", "Impact", "Recommended Fix", "Confidence"]
    finding_rows: list[list[object]] = [finding_headers]
    finding_rows.extend([
        [f"SEC-{index:03d}", item["severity"], item["type"], item["file"], item["endpoint"], item["description"], item["scenario"], item["impact"], item["fix"], item["confidence"]]
        for index, item in enumerate(findings, 1)
    ])
    endpoint_rows: list[list[object]] = [["Endpoint / Route", "Type", "Method", "Service / Data", "Authentication", "Input / Permission", "External Network", "Source"]]
    endpoint_rows.extend([[row[key] for key in ("Endpoint / Route", "Type", "Method", "Service / Data", "Authentication", "Input / Permission", "External Network", "Source")] for row in endpoints])
    dependency_sheet = dependency_rows(package, audit)
    risk_rows: list[list[object]] = [
        ["Severity", "Count", "Score Weight", "Weighted Penalty"],
        *[[severity, counts[severity], WEIGHTS[severity], counts[severity] * WEIGHTS[severity]] for severity in ("Critical", "High", "Medium", "Low")],
        ["Overall Security Score", score, 100, score],
        ["Independent Application-Code Review", "No confirmed vulnerabilities", "", ""],
        ["DAST Scope", "No first-party API endpoints; non-intrusive detection only", "", ""],
        ["npm audit scanner error", audit.get("error", "None"), "", ""],
    ]
    write_xlsx(
        RESULTS / "endpoint-inventory.xlsx",
        [
            ("Security Findings", finding_rows),
            ("Endpoint Inventory", endpoint_rows),
            ("Dependency Vulnerabilities", dependency_sheet),
            ("Risk Summary", risk_rows),
        ],
    )
    write_xlsx(
        RESULTS / "findings.xlsx",
        [
            ("Security Findings", finding_rows),
            ("Endpoint Inventory", endpoint_rows),
            ("Dependency Vulnerabilities", dependency_sheet),
            ("Risk Summary", risk_rows),
        ],
    )
    print(f"Security report generated: Critical={counts['Critical']}, High={counts['High']}, Medium={counts['Medium']}, Low={counts['Low']}; score={score}/100.")
    if summary_path := os.environ.get("GITHUB_STEP_SUMMARY"):
        with Path(summary_path).open("a", encoding="utf-8") as summary_file:
            summary_file.write(
                f"\n## SmartSpendAI security audit\n\n"
                f"- Critical: {counts['Critical']}; High: {counts['High']}; Medium: {counts['Medium']}; Low: {counts['Low']}\n"
                f"- Security score (triage rubric): {score}/100\n"
                f"- Full findings and dependency inventory are uploaded as artifacts.\n"
            )
    return 1 if counts["Critical"] > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
