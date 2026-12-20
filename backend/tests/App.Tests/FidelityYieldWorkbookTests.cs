using System.IO.Compression;
using System.Text;
using PortfolioTerminal.Portfolio.MoneyMarket;

namespace PortfolioTerminal.Tests;

public sealed class FidelityYieldWorkbookTests
{
    [Fact]
    public void ReadsAllThreeSampleShareClassesWithPreciseDailyFactors()
    {
        using var workbook=Workbook(
            Row(3,"IE000H9J0QX4","17/12/2026","0.000119422","4.36"),
            Row(4,"IE000AZVL3K0","17/12/2026","0.000074148","2.71"),
            Row(5,"IE0002RUHW32","17/12/2026","0.000116896","4.27"));
        var rows=FidelityYieldWorkbook.Read(workbook,new HashSet<string>{"IE000H9J0QX4","IE000AZVL3K0","IE0002RUHW32"},"sample");
        Assert.Equal(3,rows.Count);
        Assert.Equal(0.000119422m,rows.Single(r=>r.Isin=="IE000H9J0QX4").DailyFactor);
        Assert.Equal(0.000074148m,rows.Single(r=>r.Isin=="IE000AZVL3K0").DailyFactor);
        Assert.Equal(0.000116896m,rows.Single(r=>r.Isin=="IE0002RUHW32").DailyFactor);
        Assert.All(rows,r=>Assert.False(r.Estimated));
    }

    [Fact]
    public void MultiDayFactorUsesAnnualDailyYieldRatherThanDoubleCounting()
    {
        using var workbook=Workbook(Row(3,"IE000H9J0QX4","17/12/2026","0.000358266","4.36"));
        var row=Assert.Single(FidelityYieldWorkbook.Read(workbook,new HashSet<string>{"IE000H9J0QX4"},"sample"));
        Assert.True(row.Estimated);
        Assert.Equal(0.0436m/365m,row.DailyFactor);
    }

    [Fact]
    public void RejectsMissingOrDuplicateFundRows()
    {
        using var empty=Workbook(Row(3,"OTHER","17/12/2026","0.000119422","4.36"));
        Assert.Throws<InvalidDataException>(()=>FidelityYieldWorkbook.Read(empty,new HashSet<string>{"IE000H9J0QX4"},"sample"));
        using var duplicate=Workbook(Row(3,"IE000H9J0QX4","17/12/2026","0.000119422","4.36"),Row(4,"IE000H9J0QX4","17/12/2026","0.000119422","4.36"));
        Assert.Throws<InvalidDataException>(()=>FidelityYieldWorkbook.Read(duplicate,new HashSet<string>{"IE000H9J0QX4"},"sample"));
    }

    [Fact]
    public async Task ExplicitRetryBypassesCachedFailureWhileAutomaticRefreshUsesCache()
    {
        using var handler = new UnavailableHandler();
        using var http = new HttpClient(handler);
        await using var source = new PortfolioTerminal.Data.AppDataSource(null);
        using var cache = new FidelityRefreshCache();
        var provider = new FidelityYieldProvider(http, source, TimeProvider.System, cache);
        var failed = await provider.RefreshAsync(default);
        Assert.Equal(2, failed.Warnings.Count);
        Assert.Equal(2, handler.Requests);
        Assert.Same(failed, await provider.RefreshAsync(default));
        Assert.Equal(2, handler.Requests);
        var retried = await provider.RefreshAsync(true, default);
        Assert.NotSame(failed, retried);
        Assert.Equal(4, handler.Requests);
        Assert.Same(retried, await provider.RefreshAsync(default));
    }

    private sealed class UnavailableHandler : HttpMessageHandler
    {
        public int Requests { get; private set; }
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Requests++;
            return Task.FromResult(new HttpResponseMessage(System.Net.HttpStatusCode.ServiceUnavailable));
        }
    }

    private static MemoryStream Workbook(params string[] rows)
    {
        var buffer=new MemoryStream();
        using(var archive=new ZipArchive(buffer,ZipArchiveMode.Create,true))
        {
            Write(archive,"xl/workbook.xml","<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"/>");
            var header=Row(2,"ISIN","Valuation Date","Distribution Factor","Daily Yield","NAV","Share Class Name");
            Write(archive,"xl/worksheets/sheet1.xml",$"<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>{header}{string.Concat(rows)}</sheetData></worksheet>");
        }
        buffer.Position=0; return buffer;
    }
    private static string Row(int number,string isin,string date,string factor,string annual,string nav="1.00",string share="Class R Flex Distributing") =>
        $"<row r=\"{number}\">{string.Concat(new[]{isin,date,factor,annual,nav,share}.Select((x,i)=>$"<c r=\"{(char)('A'+i)}{number}\" t=\"inlineStr\"><is><t>{x}</t></is></c>"))}</row>";
    private static void Write(ZipArchive zip,string name,string text)
    {
        using var stream=zip.CreateEntry(name).Open(); using var writer=new StreamWriter(stream,Encoding.UTF8); writer.Write(text);
    }
}
