# Qlik → Power BI Migration Report
> Generated: 2026-07-14T09:31:33.067Z

## Summary Statistics

| Metric | Count |
|--------|-------|
| Tables Processed | 8 |
| Measures Translated | 6 |
| Measures Fallback | 0 |
| Visuals Mapped | 24 |
| Visuals Unsupported | 0 |
| Visuals Skipped | 3 |
| Visuals Fallback | 0 |
| Relationships Created | 7 |
| Pages Created | 1 |
| Validation Errors | 0 |
| Tables With Live Source | 7 |
| Tables With Sample Fallback | 1 |
| Qlik Associations Detected | 7 |
| Relationships Skipped | 0 |
| Relationships Duplicate | 0 |
| Relationships Deactivated | 0 |
| Relationships Cardinality Unresolved | 0 |
| Synthetic Keys Detected | 1 |
| Visuals Duplicate | 0 |

## WARNINGS (10)

### VISUAL

- **`8802d4df-dba0-4dcf-bad0-099f8a4b6c54`**: Qlik object "OrderDate" (listbox) is not placed on any sheet — excluded from migration
  > _Only visuals placed on a real Qlik sheet are migrated; this object exists in the app but was never added to a sheet._
- **`c3c7b797-a84b-4096-a982-a517770bec4a`**: Qlik object "Product Name" (listbox) is not placed on any sheet — excluded from migration
  > _Only visuals placed on a real Qlik sheet are migrated; this object exists in the app but was never added to a sheet._
- **`1861dc7b-18f6-48c9-b933-caa1095a337e`**: Qlik object "Subcategory" (listbox) is not placed on any sheet — excluded from migration
  > _Only visuals placed on a real Qlik sheet are migrated; this object exists in the app but was never added to a sheet._
- **`GbmPpjx`**: [FIELD] Visual "GbmPpjx" has no resolvable table from its fields — defaulted to first table "Product"
  > _dimensions: []_
- **`PBmxPvX`**: [FIELD] Visual "PBmxPvX" has no resolvable table from its fields — defaulted to first table "Product"
  > _dimensions: []_
- **`SaeEXmJ`**: [FIELD] Visual "SaeEXmJ" has no resolvable table from its fields — defaulted to first table "Product"
  > _dimensions: []_
- **`pjGuEm`**: [FIELD] Visual "pjGuEm" has no resolvable table from its fields — defaulted to first table "Product"
  > _dimensions: []_
- **`KZEhsd`**: [FIELD] Visual "KZEhsd" has no resolvable table from its fields — defaulted to first table "Product"
  > _dimensions: []_
- **`zSczQ`**: [FIELD] Visual "zSczQ" has no resolvable table from its fields — defaulted to first table "Product"
  > _dimensions: []_

### SOURCE

- **`Calendar`**: [SOURCE] No external connection string found in the Qlik load script for "Calendar" — partition uses 1127 row(s) extracted live from Qlik via the Engine API
  > _This is real data pulled from the Qlik app (not fabricated), but it is a snapshot, not a live connection. Replace the Source step with the original system once confirmed._

## INFOS (26)

### RELATIONSHIP

- **`relationship-5`**: Synthetic key resolved — composite field "BusinessEntityID-SalesPersonID" mapped to SalesOrderHeader.SalesPersonID -> SalesPerson.BusinessEntityID
  > _Composite association split into original fields: BusinessEntityID, SalesPersonID_
- **`relationship-5`**: Relationship column type mismatch reconciled — SalesOrderHeader.SalesPersonID was string, SalesPerson.BusinessEntityID was int64, both set to int64
  > _One side had fallen back to the sample-inference default; the other side's Qlik-tag-resolved type was adopted._

### REPORT

- **`pages`**: [REPORT] Building 1 page(s): ReportSection1="Sheet 1"
- **`6c0bcd245e6344ec8c88`**: [VISUAL] Created card visual — pos {x:200, y:83, w:153, h:79}
  > _sourceQlikVisualId=GbmPpjx sourceQlikSheetId=tjNh sourceQlikVisualType=kpi sourceQlikTitle="" fallbackUsed=false_
- **`3c4b42be723147e88c1c`**: [VISUAL] Created slicer visual — pos {x:9, y:64, w:113, h:64}
  > _sourceQlikVisualId=dzBw sourceQlikSheetId=tjNh sourceQlikVisualType=filterpane sourceQlikTitle="" fallbackUsed=false_
- **`3da5dcb40c3d435096d4`**: [VISUAL] Created slicer visual — pos {x:9, y:155, w:113, h:64}
  > _sourceQlikVisualId=JPFfjk sourceQlikSheetId=tjNh sourceQlikVisualType=filterpane sourceQlikTitle="" fallbackUsed=false_
- **`2783dfa4d03640019f8e`**: [VISUAL] Created card visual — pos {x:417, y:83, w:153, h:71}
  > _sourceQlikVisualId=PBmxPvX sourceQlikSheetId=tjNh sourceQlikVisualType=kpi sourceQlikTitle="" fallbackUsed=false_
- **`88b4a255c6074c5795ab`**: [VISUAL] Created card visual — pos {x:882, y:86, w:141, h:75}
  > _sourceQlikVisualId=SaeEXmJ sourceQlikSheetId=tjNh sourceQlikVisualType=kpi sourceQlikTitle="" fallbackUsed=false_
- **`bd3c76669fb14087a19f`**: [VISUAL] Created slicer visual — pos {x:10, y:251, w:113, h:71}
  > _sourceQlikVisualId=YDMsLg sourceQlikSheetId=tjNh sourceQlikVisualType=filterpane sourceQlikTitle="" fallbackUsed=false_
- **`7571c38e1f1e4152936a`**: [VISUAL] Created donutChart visual — pos {x:160, y:197, w:506, h:209}
  > _sourceQlikVisualId=HHxgmbM sourceQlikSheetId=tjNh sourceQlikVisualType=piechart sourceQlikTitle="Category Vs Amount" fallbackUsed=false_
- **`1ccf50d7eeb941a4ae2a`**: [VISUAL] Created areaChart visual — pos {x:160, y:450, w:1093, h:240}
  > _sourceQlikVisualId=PCsyf sourceQlikSheetId=tjNh sourceQlikVisualType=areachart sourceQlikTitle="Revenue Trend" fallbackUsed=false_
- **`bac676a9a7054cf2ae54`**: [VISUAL] Created clusteredBarChart visual — pos {x:693, y:210, w:560, h:210}
  > _sourceQlikVisualId=sePpw sourceQlikSheetId=tjNh sourceQlikVisualType=barchart sourceQlikTitle="SubCategory Vs Total Amount" fallbackUsed=false_
- **`2784272cdf0945d78c42`**: [VISUAL] Created textbox visual — pos {x:145, y:8, w:1118, h:56}
  > _sourceQlikVisualId=pjGuEm sourceQlikSheetId=tjNh sourceQlikVisualType=sn-text sourceQlikTitle="" fallbackUsed=false_
- **`151d291ec7904f40a8a2`**: [VISUAL] Created card visual — pos {x:650, y:86, w:144, h:71}
  > _sourceQlikVisualId=KZEhsd sourceQlikSheetId=tjNh sourceQlikVisualType=kpi sourceQlikTitle="" fallbackUsed=false_
- **`37658fe0f4e24e40b0a9`**: [VISUAL] Created card visual — pos {x:1111, y:79, w:141, h:87}
  > _sourceQlikVisualId=zSczQ sourceQlikSheetId=tjNh sourceQlikVisualType=kpi sourceQlikTitle="" fallbackUsed=false_
- **`ReportSection1`**: [REPORT] Created page "Sheet 1" (ReportSection1) with 12 visual(s)
- **`validation`**: [VALIDATION] report.json valid — reportVersionAtImport present — 1 page(s), 12 visual(s)
- **`zip-validation`**: [VALIDATION] ZIP: PASS | PBIR pages: 1 | PBIR visuals: 12

### VISUAL

- **`dzBw`**: [FIELD] Ambiguous field "OrderDate" resolved via relationship to "Calendar" (one side)
  > _Candidates were: SalesOrderHeader, Calendar_

### SOURCE

- **`Product`**: [SOURCE] Live connection detected — LIB CONNECT TO 'Microsoft_SQL_Server_UIAP-S-SQL-01V' → AdventureWorksMar2022.Production.Product
  > _Parsed server: UIAP-S-SQL-01V_
- **`ProductSubcategory`**: [SOURCE] Live connection detected — LIB CONNECT TO 'Microsoft_SQL_Server_UIAP-S-SQL-01V' → AdventureWorksMar2022.Production.ProductSubcategory
  > _Parsed server: UIAP-S-SQL-01V_
- **`Customer`**: [SOURCE] Live connection detected — LIB CONNECT TO 'Microsoft_SQL_Server_UIAP-S-SQL-01V' → AdventureWorksMar2022.Sales.Customer
  > _Parsed server: UIAP-S-SQL-01V_
- **`SalesOrderDetail`**: [SOURCE] Live connection detected — LIB CONNECT TO 'Microsoft_SQL_Server_UIAP-S-SQL-01V' → AdventureWorksMar2022.Sales.SalesOrderDetail
  > _Parsed server: UIAP-S-SQL-01V_
- **`SalesOrderHeader`**: [SOURCE] Live connection detected — LIB CONNECT TO 'Microsoft_SQL_Server_UIAP-S-SQL-01V' → AdventureWorksMar2022.Sales.SalesOrderHeader
  > _Parsed server: UIAP-S-SQL-01V_
- **`SalesPerson`**: [SOURCE] Live connection detected — LIB CONNECT TO 'Microsoft_SQL_Server_UIAP-S-SQL-01V' → AdventureWorksMar2022.Sales.SalesPerson
  > _Parsed server: UIAP-S-SQL-01V_
- **`ProductCategory`**: [SOURCE] Live connection detected — LIB CONNECT TO 'Microsoft_SQL_Server_UIAP-S-SQL-01V' → AdventureWorksMar2022.Production.ProductCategory
  > _Parsed server: UIAP-S-SQL-01V_

## Manual Review Queue

Items below require human attention before the Power BI report is production-ready:

_None — all expressions were translated successfully._