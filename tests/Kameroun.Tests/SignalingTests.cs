using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc.Testing;

namespace Kameroun.Tests;

public class SignalingTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    const string Channel = "AAAAAAAAAAAAAAAAAAAAAA";

    async Task<WebSocket> ConnectAsync()
    {
        var client = factory.Server.CreateWebSocketClient();
        return await client.ConnectAsync(new Uri(factory.Server.BaseAddress, "/ws"), CancellationToken.None);
    }

    static Task SendAsync(WebSocket ws, object message) =>
        ws.SendAsync(JsonSerializer.SerializeToUtf8Bytes(message), WebSocketMessageType.Text, true, CancellationToken.None);

    static async Task<JsonElement> ReceiveAsync(WebSocket ws)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var buffer = new byte[70_000];
        var result = await ws.ReceiveAsync(buffer, cts.Token);
        if (result.MessageType == WebSocketMessageType.Close) return JsonDocument.Parse("""{"t":"closed"}""").RootElement;
        return JsonDocument.Parse(Encoding.UTF8.GetString(buffer, 0, result.Count)).RootElement;
    }

    [Fact]
    public async Task MembersGetPresenceAndMessages()
    {
        using var a = await ConnectAsync();
        using var b = await ConnectAsync();

        await SendAsync(a, new { t = "sub", ch = new[] { Channel } });
        var p = await ReceiveAsync(a);
        Assert.Equal("presence", p.GetProperty("t").GetString());
        Assert.Equal(0, p.GetProperty("n").GetInt32());

        await SendAsync(b, new { t = "sub", ch = new[] { Channel } });
        Assert.Equal(1, (await ReceiveAsync(b)).GetProperty("n").GetInt32());
        Assert.Equal(1, (await ReceiveAsync(a)).GetProperty("n").GetInt32());

        await SendAsync(a, new { t = "pub", ch = Channel, d = "opaque" });
        var m = await ReceiveAsync(b);
        Assert.Equal("msg", m.GetProperty("t").GetString());
        Assert.Equal("opaque", m.GetProperty("d").GetString());

        await b.CloseAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None);
        var left = await ReceiveAsync(a);
        Assert.Equal("presence", left.GetProperty("t").GetString());
        Assert.Equal(0, left.GetProperty("n").GetInt32());
    }

    [Fact]
    public async Task ANonMemberCannotPublish()
    {
        using var a = await ConnectAsync();
        using var b = await ConnectAsync();
        const string ch = "BBBBBBBBBBBBBBBBBBBBBB";

        await SendAsync(a, new { t = "sub", ch = new[] { ch } });
        await ReceiveAsync(a);
        await SendAsync(b, new { t = "pub", ch, d = "intruder" });
        await SendAsync(b, new { t = "ping" });
        Assert.Equal("pong", (await ReceiveAsync(b)).GetProperty("t").GetString());

        await SendAsync(a, new { t = "ping" });
        Assert.Equal("pong", (await ReceiveAsync(a)).GetProperty("t").GetString());
    }

    [Fact]
    public async Task AnInvalidChannelClosesTheConnection()
    {
        using var a = await ConnectAsync();
        await SendAsync(a, new { t = "sub", ch = new[] { "short" } });
        Assert.Equal("closed", (await ReceiveAsync(a)).GetProperty("t").GetString());
    }

    [Fact]
    public async Task HealthEndpointAnswers()
    {
        var client = factory.CreateClient();
        var json = await client.GetStringAsync("/api/health");
        Assert.Contains("ok", json);
    }
}

public class MediaRelayTests(WebApplicationFactory<Program> factory) : IClassFixture<WebApplicationFactory<Program>>
{
    const string Channel = "CCCCCCCCCCCCCCCCCCCCCC";

    async Task<WebSocket> ConnectAsync(string channel = Channel)
    {
        var client = factory.Server.CreateWebSocketClient();
        return await client.ConnectAsync(new Uri(factory.Server.BaseAddress, $"/media?ch={channel}"), CancellationToken.None);
    }

    [Fact]
    public async Task BinaryFramesGoToTheOtherMember()
    {
        using var a = await ConnectAsync();
        using var b = await ConnectAsync();
        await Task.Delay(100);

        var frame = new byte[100_000];
        Random.Shared.NextBytes(frame);
        await a.SendAsync(frame, WebSocketMessageType.Binary, true, CancellationToken.None);

        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var received = new MemoryStream();
        var buffer = new byte[16_384];
        ValueWebSocketReceiveResult result;
        do
        {
            result = await b.ReceiveAsync(buffer.AsMemory(), cts.Token);
            received.Write(buffer, 0, result.Count);
        } while (!result.EndOfMessage);

        Assert.Equal(WebSocketMessageType.Binary, result.MessageType);
        Assert.Equal(frame, received.ToArray());
    }

    [Fact]
    public async Task AnInvalidChannelIsRefused()
    {
        var client = factory.Server.CreateWebSocketClient();
        await Assert.ThrowsAnyAsync<Exception>(() =>
            client.ConnectAsync(new Uri(factory.Server.BaseAddress, "/media?ch=bad"), CancellationToken.None));
    }
}
