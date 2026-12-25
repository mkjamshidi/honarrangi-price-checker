<#
.SYNOPSIS
  Read-only schema discovery for Dasht SQL Server on SRVDASHT (localhost,49900).
  Exports ONLY sanitized table/column/key/trigger metadata to dasht_schema.json.
  Zero customer rows, zero invoices, zero passwords/secrets.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\discover_dasht_schema.ps1
  powershell -ExecutionPolicy Bypass -File .\discover_dasht_schema.ps1 -ServerInstance "localhost,49900" -OutputPath ".\dasht_schema.json"
#>
[CmdletBinding()]
param(
  [string]$ServerInstance = "localhost,49900",
  [string]$OutputPath = ".\dasht_schema.json"
)

$ErrorActionPreference = "Stop"

function Invoke-SqlMetaQuery {
  param(
    [string]$Server,
    [string]$Database,
    [string]$Query
  )
  $cs = "Server=$Server;Database=$Database;Integrated Security=True;TrustServerCertificate=True;Connection Timeout=10;"
  $conn = New-Object System.Data.SqlClient.SqlConnection $cs
  try {
    $conn.Open()
    $cmd = $conn.CreateCommand()
    $cmd.CommandTimeout = 20
    $cmd.CommandText = $Query
    $adapter = New-Object System.Data.SqlClient.SqlDataAdapter $cmd
    $dt = New-Object System.Data.DataTable
    [void]$adapter.Fill($dt)
    return $dt
  } finally {
    if ($conn.State -eq 'Open') { $conn.Close() }
    $conn.Dispose()
  }
}

Write-Host "[1/3] Listing user databases on $ServerInstance (read-only Windows Auth)..." -ForegroundColor Cyan
$dbsDt = Invoke-SqlMetaQuery -Server $ServerInstance -Database "master" -Query @"
SELECT name, state_desc, compatibility_level
FROM sys.databases
WHERE database_id > 4 AND state_desc = 'ONLINE'
ORDER BY name;
"@

$result = [ordered]@{
  generated_at = (Get-Date).ToString("o")
  server       = $ServerInstance
  databases    = @()
  note         = "Metadata only. Zero row data, zero credentials, zero customer/invoice content."
}

$keywordPattern = 'item|good|kala|prod|barcod|pric|fee|code|stock|inv|unit|group|cat|mahsool|ghimat'

foreach ($dbRow in $dbsDt.Rows) {
  $dbName = [string]$dbRow.name
  Write-Host "[2/3] Inspecting metadata for database: $dbName" -ForegroundColor Yellow

  $tablesDt = Invoke-SqlMetaQuery -Server $ServerInstance -Database $dbName -Query @"
SELECT
  s.name AS schema_name,
  t.name AS table_name,
  ISNULL(SUM(p.rows), 0) AS est_rows,
  (SELECT COUNT(*) FROM sys.triggers tr WHERE tr.parent_id = t.object_id) AS trigger_count
FROM sys.tables t
JOIN sys.schemas s ON s.schema_id = t.schema_id
LEFT JOIN sys.partitions p ON p.object_id = t.object_id AND p.index_id IN (0, 1)
GROUP BY s.name, t.name, t.object_id
ORDER BY s.name, t.name;
"@

  $candidateTables = @()
  $allTablesSummary = @()

  foreach ($tRow in $tablesDt.Rows) {
    $schema = [string]$tRow.schema_name
    $table  = [string]$tRow.table_name
    $rows   = [int64]$tRow.est_rows
    $trigs  = [int]$tRow.trigger_count

    $allTablesSummary += [ordered]@{
      schema        = $schema
      table         = $table
      est_rows      = $rows
      trigger_count = $trigs
    }

    if ($table -match $keywordPattern) {
      $candidateTables += [ordered]@{
        schema        = $schema
        table         = $table
        est_rows      = $rows
        trigger_count = $trigs
        columns       = @()
      }
    }
  }

  $colsDt = Invoke-SqlMetaQuery -Server $ServerInstance -Database $dbName -Query @"
SELECT
  TABLE_SCHEMA AS schema_name,
  TABLE_NAME AS table_name,
  COLUMN_NAME AS column_name,
  DATA_TYPE AS data_type,
  CHARACTER_MAXIMUM_LENGTH AS max_length,
  IS_NULLABLE AS is_nullable,
  ORDINAL_POSITION AS ordinal_pos
FROM INFORMATION_SCHEMA.COLUMNS
ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION;
"@

  $colMap = @{}
  foreach ($cRow in $colsDt.Rows) {
    $key = "$($cRow.schema_name).$($cRow.table_name)"
    if (-not $colMap.ContainsKey($key)) { $colMap[$key] = @() }
    $colMap[$key] += [ordered]@{
      name        = [string]$cRow.column_name
      type        = [string]$cRow.data_type
      max_length  = if ($cRow.max_length -is [DBNull]) { $null } else { [int]$cRow.max_length }
      nullable    = ([string]$cRow.is_nullable -eq "YES")
    }
  }

  foreach ($ct in $candidateTables) {
    $key = "$($ct.schema).$($ct.table)"
    if ($colMap.ContainsKey($key)) {
      $ct.columns = $colMap[$key]
    }
  }

  $result.databases += [ordered]@{
    name             = $dbName
    compat_level     = [int]$dbRow.compatibility_level
    table_count      = $allTablesSummary.Count
    candidate_tables = $candidateTables
    all_tables       = $allTablesSummary
  }
}

Write-Host "[3/3] Writing sanitized schema report to $OutputPath..." -ForegroundColor Green
$result | ConvertTo-Json -Depth 8 | Set-Content -Path $OutputPath -Encoding UTF8
Write-Host "Done! Review $OutputPath (contains metadata only) and share it to wire exact Dasht queries." -ForegroundColor Green
