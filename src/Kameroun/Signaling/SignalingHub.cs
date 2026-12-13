using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Threading.Channels;

namespace Kameroun.Signaling;

/// <summary>
/// Relays opaque messages between WebSocket clients that subscribe to the same channel.
/// </summary>
/// <remarks>
/// The hub knows only random channel identifiers. The clients encrypt and sign all payloads
/// end to end, thus the hub cannot read or change them (see docs/ARCHITECTURE.md).
/// The hub keeps no state on disk. All state is in memory and is lost at a restart;
/// the clients subscribe again when they connect again.
/// </remarks>
internal sealed partial class SignalingHub(ILogger<SignalingHub> log)
{
    public const int MaxMessageBytes = 64 * 1024;
    public const int MaxChannelsPerConnection = 64;
    public const int MaxMembersPerChannel = 8;
    public const int MaxConnectionsPerAddress = 32;
    public const int MaxMessagesPerSecond = 100;
    const int OutboxCapacity = 512;

    readonly ConcurrentDictionary<string, HashSet<Connection>> channels = new();
    readonly ConcurrentDictionary<string, int> connectionsPerAddress = new();
    readonly Lock gate = new();
    int connectionCount;

    public int ConnectionCount => Volatile.Read(ref connectionCount);

    [GeneratedRegex("^[A-Za-z0-9_-]{16,64}$")]
    private static partial Regex ChannelIdPattern();

    public static bool IsValidChannelId(string? id) => id is not null && ChannelIdPattern().IsMatch(id);

    public bool TryReserveAddress(string address)
    {
        var count = connectionsPerAddress.AddOrUpdate(address, 1, (_, n) => n + 1);
        if (count <= MaxConnectionsPerAddress) return true;
        ReleaseAddress(address);
        return false;
    }

    public void ReleaseAddress(string address)
    {
        var count = connectionsPerAddress.AddOrUpdate(address, 0, (_, n) => n - 1);
        if (count <= 0) connectionsPerAddress.TryRemove(new KeyValuePair<string, int>(address, count));
    }

    /// <summary>Runs one client connection until the client or the server closes it.</summary>
    public async Task RunAsync(WebSocket socket, CancellationToken stop)
    {
        var connection = new Connection(socket);
        Interlocked.Increment(ref connectionCount);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(stop);
        var writer = WriteLoopAsync(connection, cts.Token);
        try
        {
            await ReadLoopAsync(connection, cts.Token);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException)
        {
            // The client went away. This is normal for mobile networks.
        }
        finally
        {
            RemoveAll(connection);
            connection.Outbox.Writer.TryComplete();
            await cts.CancelAsync();
            try { await writer; } catch (OperationCanceledException) { }
            Interlocked.Decrement(ref connectionCount);
            if (socket.State is WebSocketState.Open or WebSocketState.CloseReceived)
            {
                try
                {
                    using var closeCts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                    await socket.CloseAsync(connection.CloseStatus, connection.CloseReason, closeCts.Token);
                }
                catch (Exception e) when (e is WebSocketException or OperationCanceledException) { }
            }
        }
    }

    async Task ReadLoopAsync(Connection c, CancellationToken ct)
    {
        var buffer = new byte[MaxMessageBytes];
        var windowStart = Environment.TickCount64;
        var windowCount = 0;
        while (!ct.IsCancellationRequested && c.Socket.State == WebSocketState.Open)
        {
            var length = 0;
            ValueWebSocketReceiveResult result;
            do
            {
                if (length == buffer.Length)
                {
                    c.Close(WebSocketCloseStatus.MessageTooBig, "message too big");
                    return;
                }
                result = await c.Socket.ReceiveAsync(buffer.AsMemory(length), ct);
                if (result.MessageType == WebSocketMessageType.Close) return;
                length += result.Count;
            } while (!result.EndOfMessage);

            // A simple rate limit stops one client from flooding the other members.
            var now = Environment.TickCount64;
            if (now - windowStart >= 1000) { windowStart = now; windowCount = 0; }
            if (++windowCount > MaxMessagesPerSecond)
            {
                c.Close(WebSocketCloseStatus.PolicyViolation, "too many messages");
                return;
            }

            if (result.MessageType != WebSocketMessageType.Text || !Handle(c, buffer.AsSpan(0, length)))
            {
                c.Close(WebSocketCloseStatus.InvalidPayloadData, "invalid message");
                return;
            }
            if (c.CloseRequested) return;
        }
    }

    static async Task WriteLoopAsync(Connection c, CancellationToken ct)
    {
        await foreach (var text in c.Outbox.Reader.ReadAllAsync(ct))
        {
            await c.Socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, ct);
        }
    }

    /// <summary>Handles one client message. Returns false if the message is not valid.</summary>
    bool Handle(Connection c, ReadOnlySpan<byte> json)
    {
        JsonDocument doc;
        try { doc = JsonDocument.Parse(json.ToArray()); }
        catch (JsonException) { return false; }
        using (doc)
        {
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("t", out var t)) return false;
            switch (t.GetString())
            {
                case "sub":
                    return ForEachChannel(root, ch => Subscribe(c, ch));
                case "unsub":
                    return ForEachChannel(root, ch => { Unsubscribe(c, ch); return true; });
                case "pub":
                    if (!root.TryGetProperty("ch", out var chEl) || chEl.ValueKind != JsonValueKind.String) return false;
                    if (!root.TryGetProperty("d", out var dEl) || dEl.ValueKind != JsonValueKind.String) return false;
                    var ch = chEl.GetString();
                    if (!IsValidChannelId(ch)) return false;
                    Publish(c, ch!, dEl.GetString()!);
                    return true;
                case "ping":
                    c.Send("""{"t":"pong"}""");
                    return true;
                default:
                    return false;
            }
        }
    }

    static bool ForEachChannel(JsonElement root, Func<string, bool> action)
    {
        if (!root.TryGetProperty("ch", out var list) || list.ValueKind != JsonValueKind.Array) return false;
        foreach (var item in list.EnumerateArray())
        {
            var id = item.ValueKind == JsonValueKind.String ? item.GetString() : null;
            if (!IsValidChannelId(id)) return false;
            if (!action(id!)) return false;
        }
        return true;
    }

    bool Subscribe(Connection c, string channel)
    {
        List<Connection> others;
        lock (gate)
        {
            if (c.Channels.Contains(channel)) return true;
            if (c.Channels.Count >= MaxChannelsPerConnection)
            {
                c.Close(WebSocketCloseStatus.PolicyViolation, "too many channels");
                return true;
            }
            var members = channels.GetOrAdd(channel, _ => []);
            if (members.Count >= MaxMembersPerChannel)
            {
                c.Send(Json(new { t = "full", ch = channel }));
                return true;
            }
            members.Add(c);
            c.Channels.Add(channel);
            others = members.Where(m => m != c).ToList();
        }
        c.Send(Presence(channel, others.Count));
        foreach (var other in others) other.Send(Presence(channel, others.Count));
        return true;
    }

    void Unsubscribe(Connection c, string channel)
    {
        List<Connection> others;
        lock (gate)
        {
            if (!c.Channels.Remove(channel)) return;
            if (!channels.TryGetValue(channel, out var members)) return;
            members.Remove(c);
            if (members.Count == 0) channels.TryRemove(channel, out _);
            others = members.ToList();
        }
        foreach (var other in others) other.Send(Presence(channel, others.Count - 1));
    }

    void RemoveAll(Connection c)
    {
        string[] list;
        lock (gate) list = c.Channels.ToArray();
        foreach (var ch in list) Unsubscribe(c, ch);
    }

    void Publish(Connection c, string channel, string data)
    {
        Connection[] others;
        lock (gate)
        {
            // Only a member of the channel can send to the channel.
            if (!c.Channels.Contains(channel) || !channels.TryGetValue(channel, out var members)) return;
            others = members.Where(m => m != c).ToArray();
        }
        var text = Json(new { t = "msg", ch = channel, d = data });
        foreach (var other in others)
        {
            if (!other.Send(text)) log.LogDebug("A slow client lost a message.");
        }
    }

    static string Presence(string channel, int others) => Json(new { t = "presence", ch = channel, n = others });

    static string Json<T>(T value) => JsonSerializer.Serialize(value);

    sealed class Connection(WebSocket socket)
    {
        public WebSocket Socket { get; } = socket;
        public HashSet<string> Channels { get; } = [];
        public Channel<string> Outbox { get; } = Channel.CreateBounded<string>(new BoundedChannelOptions(OutboxCapacity)
        {
            SingleReader = true,
            FullMode = BoundedChannelFullMode.DropWrite,
        });
        public bool CloseRequested { get; private set; }
        public WebSocketCloseStatus CloseStatus { get; private set; } = WebSocketCloseStatus.NormalClosure;
        public string CloseReason { get; private set; } = "";

        public bool Send(string text) => Outbox.Writer.TryWrite(text);

        public void Close(WebSocketCloseStatus status, string reason)
        {
            CloseRequested = true;
            CloseStatus = status;
            CloseReason = reason;
        }
    }
}
