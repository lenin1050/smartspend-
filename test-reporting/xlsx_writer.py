"""Minimal dependency-free XLSX writer for CI report artifacts."""

from __future__ import annotations

from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile


MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG_REL_NS = "http://schemas.openxmlformats.org/package/2006/relationships"
CONTENT_NS = "http://schemas.openxmlformats.org/package/2006/content-types"
ET.register_namespace("", MAIN_NS)
ET.register_namespace("r", REL_NS)


def column_name(index: int) -> str:
    result = ""
    while index:
        index, remainder = divmod(index - 1, 26)
        result = chr(65 + remainder) + result
    return result


def worksheet_xml(rows: list[list[object]]) -> bytes:
    root = ET.Element(f"{{{MAIN_NS}}}worksheet")
    data = ET.SubElement(root, f"{{{MAIN_NS}}}sheetData")
    for row_index, values in enumerate(rows, start=1):
        row = ET.SubElement(data, f"{{{MAIN_NS}}}row", {"r": str(row_index)})
        for column_index, value in enumerate(values, start=1):
            reference = f"{column_name(column_index)}{row_index}"
            if isinstance(value, bool):
                cell = ET.SubElement(row, f"{{{MAIN_NS}}}c", {"r": reference, "t": "b"})
                ET.SubElement(cell, f"{{{MAIN_NS}}}v").text = "1" if value else "0"
            elif isinstance(value, (int, float)):
                cell = ET.SubElement(row, f"{{{MAIN_NS}}}c", {"r": reference})
                ET.SubElement(cell, f"{{{MAIN_NS}}}v").text = str(value)
            else:
                cell = ET.SubElement(row, f"{{{MAIN_NS}}}c", {"r": reference, "t": "inlineStr"})
                inline = ET.SubElement(cell, f"{{{MAIN_NS}}}is")
                text = ET.SubElement(inline, f"{{{MAIN_NS}}}t", {"{http://www.w3.org/XML/1998/namespace}space": "preserve"})
                text.text = str(value)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


def write_xlsx(path: Path, sheets: list[tuple[str, list[list[object]]]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(path, "w", ZIP_DEFLATED) as workbook:
        content_root = ET.Element(f"{{{CONTENT_NS}}}Types")
        ET.SubElement(content_root, f"{{{CONTENT_NS}}}Default", {"Extension": "rels", "ContentType": "application/vnd.openxmlformats-package.relationships+xml"})
        ET.SubElement(content_root, f"{{{CONTENT_NS}}}Default", {"Extension": "xml", "ContentType": "application/xml"})
        ET.SubElement(content_root, f"{{{CONTENT_NS}}}Override", {"PartName": "/xl/workbook.xml", "ContentType": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"})
        for index in range(1, len(sheets) + 1):
            ET.SubElement(content_root, f"{{{CONTENT_NS}}}Override", {"PartName": f"/xl/worksheets/sheet{index}.xml", "ContentType": "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"})
        workbook.writestr("[Content_Types].xml", ET.tostring(content_root, encoding="utf-8", xml_declaration=True))

        package_relationships = ET.Element(f"{{{PKG_REL_NS}}}Relationships")
        ET.SubElement(package_relationships, f"{{{PKG_REL_NS}}}Relationship", {"Id": "rId1", "Type": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument", "Target": "xl/workbook.xml"})
        workbook.writestr("_rels/.rels", ET.tostring(package_relationships, encoding="utf-8", xml_declaration=True))

        workbook_xml = ET.Element(f"{{{MAIN_NS}}}workbook")
        sheet_list = ET.SubElement(workbook_xml, f"{{{MAIN_NS}}}sheets")
        workbook_relationships = ET.Element(f"{{{PKG_REL_NS}}}Relationships")
        for index, (name, rows) in enumerate(sheets, start=1):
            ET.SubElement(sheet_list, f"{{{MAIN_NS}}}sheet", {"name": name[:31], "sheetId": str(index), f"{{{REL_NS}}}id": f"rId{index}"})
            ET.SubElement(workbook_relationships, f"{{{PKG_REL_NS}}}Relationship", {"Id": f"rId{index}", "Type": "http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet", "Target": f"worksheets/sheet{index}.xml"})
            workbook.writestr(f"xl/worksheets/sheet{index}.xml", worksheet_xml(rows))
        workbook.writestr("xl/workbook.xml", ET.tostring(workbook_xml, encoding="utf-8", xml_declaration=True))
        workbook.writestr("xl/_rels/workbook.xml.rels", ET.tostring(workbook_relationships, encoding="utf-8", xml_declaration=True))
