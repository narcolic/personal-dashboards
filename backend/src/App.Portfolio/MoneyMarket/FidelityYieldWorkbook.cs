using System.Globalization;
using System.IO.Compression;
using System.Xml;
using System.Xml.Linq;

namespace PortfolioTerminal.Portfolio.MoneyMarket;

public sealed record FidelityYieldObservation(string Isin, DateOnly Date, decimal DailyFactor,
    decimal AnnualYield, bool Estimated, string Source);

public static class FidelityYieldWorkbook
{
    private static readonly XNamespace Ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
    private static readonly string[] Required = ["ISIN", "Valuation Date", "Distribution Factor", "Daily Yield", "NAV", "Share Class Name"];

    public static IReadOnlyList<FidelityYieldObservation> Read(Stream stream, IReadOnlySet<string> expectedIsins, string source)
    {
        using var zip = new ZipArchive(stream, ZipArchiveMode.Read, leaveOpen: true);
        if (zip.Entries.Count > 200 || zip.Entries.Sum(x => x.Length) > 25_000_000) throw new InvalidDataException("Workbook exceeds decompressed size limit.");
        var stringsEntry = zip.GetEntry("xl/sharedStrings.xml");
        var strings = stringsEntry is null ? [] : ReadXml(stringsEntry).Descendants(Ns + "si")
            .Select(x => string.Concat(x.Descendants(Ns + "t").Select(t => t.Value))).ToArray();
        var workbook = zip.GetEntry("xl/workbook.xml") ?? throw new InvalidDataException("Missing workbook metadata.");
        var date1904 = (string?)ReadXml(workbook).Root?.Element(Ns + "workbookPr")?.Attribute("date1904") is "1" or "true";
        var percentStyles = PercentageStyles(zip.GetEntry("xl/styles.xml"));
        var results = new Dictionary<(string, DateOnly), FidelityYieldObservation>();
        foreach (var sheet in zip.Entries.Where(x => x.FullName.StartsWith("xl/worksheets/sheet", StringComparison.Ordinal) && x.FullName.EndsWith(".xml", StringComparison.Ordinal)))
        {
            Dictionary<string, int>? header = null;
            foreach (var row in ReadXml(sheet).Descendants(Ns + "row"))
            {
                var rawCells = row.Elements(Ns + "c").ToDictionary(c => Column((string?)c.Attribute("r")));
                var cells = rawCells.ToDictionary(x => x.Key, x => CellValue(x.Value, strings));
                if (header is null)
                {
                    var found = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
                    foreach (var pair in cells) if (!string.IsNullOrWhiteSpace(pair.Value)) found.TryAdd(pair.Value.Trim(), pair.Key);
                    if (Required.All(found.ContainsKey)) header = found;
                    continue;
                }
                string Value(string key) => cells.GetValueOrDefault(header[key], "").Trim();
                var isin = Value("ISIN");
                if (!expectedIsins.Contains(isin)) continue;
                if (!Value("Share Class Name").Equals("Class R Flex Distributing", StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException($"Unexpected share class for {isin}.");
                var date = ParseDate(Value("Valuation Date"), date1904);
                var nav = Number(Value("NAV"));
                if (nav <= 0m || nav > 2m) throw new InvalidDataException($"Invalid NAV for {isin}.");
                var factor = Number(Value("Distribution Factor"));
                var annualText = Value("Daily Yield");
                // The sample expresses yield in percentage points; Excel percentage styles store fractional values.
                var published = Number(annualText.TrimEnd('%'));
                var annualCell = rawCells[header["Daily Yield"]];
                var style = (int?)annualCell.Attribute("s") ?? 0;
                var annual = annualText.EndsWith('%') || !percentStyles.Contains(style) ? published / 100m : published;
                if (nav <= 0m || nav > 2m || annual is < -1m or > 1m || factor is < -1m or > 1m)
                    throw new InvalidDataException($"Invalid yield for {isin}.");
                var daily = factor / nav;
                // If factor is multi-day (e.g. weekend accrual), do not apply it once per calendar day.
                // Published rounded annualized daily yield gives a conservative normalized estimate.
                var estimated = Math.Abs(daily * 365m - annual) > 0.00015m;
                if (estimated) daily = annual / 365m;
                if (!results.TryAdd((isin, date), new(isin, date, daily, annual, estimated, source)))
                    throw new InvalidDataException($"Duplicate Fidelity observation for {isin} on {date}.");
            }
        }
        if (expectedIsins.Any(i => !results.Keys.Any(k => k.Item1 == i)))
            throw new InvalidDataException("Workbook did not contain every expected Fidelity share class.");
        return [.. results.Values.OrderBy(x => x.Date).ThenBy(x => x.Isin, StringComparer.Ordinal)];
    }

    private static HashSet<int> PercentageStyles(ZipArchiveEntry? entry)
    {
        if (entry is null) return [];
        var styles = ReadXml(entry);
        var percentFormats = new HashSet<int> { 9, 10 };
        foreach (var format in styles.Descendants(Ns + "numFmt"))
            if (((string?)format.Attribute("formatCode"))?.Contains('%') == true && (int?)format.Attribute("numFmtId") is int id)
                percentFormats.Add(id);
        return [.. (styles.Root?.Element(Ns + "cellXfs")?.Elements(Ns + "xf") ?? [])
            .Select((xf,index) => (Index:index, Format:(int?)xf.Attribute("numFmtId") ?? 0))
            .Where(x => percentFormats.Contains(x.Format)).Select(x => x.Index)];
    }

    private static XDocument ReadXml(ZipArchiveEntry entry)
    {
        if (entry.Length > 10_000_000) throw new InvalidDataException("Workbook XML entry exceeds size limit.");
        using var stream = entry.Open();
        using var reader = XmlReader.Create(stream, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit, XmlResolver = null, MaxCharactersInDocument = 10_000_000 });
        return XDocument.Load(reader);
    }

    private static int Column(string? reference)
    {
        if (string.IsNullOrWhiteSpace(reference)) throw new InvalidDataException("Missing cell reference.");
        int column = 0;
        foreach (var c in reference.TakeWhile(char.IsAsciiLetter)) column = checked(column * 26 + char.ToUpperInvariant(c) - 'A' + 1);
        return column;
    }

    private static string CellValue(XElement cell, string[] strings)
    {
        var value = cell.Element(Ns + "v")?.Value ?? "";
        return (string?)cell.Attribute("t") switch
        {
            "s" => strings[int.Parse(value, CultureInfo.InvariantCulture)],
            "inlineStr" => string.Concat(cell.Descendants(Ns + "t").Select(x => x.Value)),
            _ => value,
        };
    }

    private static decimal Number(string value) => decimal.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var number)
        ? number : throw new InvalidDataException($"Invalid numeric workbook value '{value}'.");

    private static DateOnly ParseDate(string value, bool date1904)
    {
        if (DateOnly.TryParseExact(value, ["d/M/yyyy", "dd/MM/yyyy", "yyyy-MM-dd"], CultureInfo.InvariantCulture, DateTimeStyles.None, out var date)) return date;
        if (double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var serial))
            return DateOnly.FromDateTime(date1904 ? new DateTime(1904, 1, 1).AddDays(serial) : DateTime.FromOADate(serial));
        throw new InvalidDataException("Invalid valuation date.");
    }
}
