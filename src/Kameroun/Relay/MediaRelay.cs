using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Threading.Channels;

namespace Kameroun.Relay;

/// <summary>
/// Relays binary media frames between the members of a channel. The devices use it when
/// WebRTC cannot make a direct connection. Thus Kameroun needs only HTTPS and no TURN server.
/// </summary>
/// <remarks>
/// The devices encrypt each frame end to end with a session key (see docs/ARCHITECTURE.md).
/// The relay cannot decrypt the frames. It does not keep, examine or change them.
/// </remarks>
internal sealed class MediaRelay(ILogger<MediaRelay> log)
{
    public const int MaxFrameBytes = 512 * 1024;
    public const int MaxMembersPerChannel = 4;
    /// <summary>The maximum average data rate that one connection can send (bytes per second).</summary>
    public const int MaxBytesPerSecond = 1_500_000;
    const int OutboxCapacity = 96;

    readonly ConcurrentDictionary<string, List<Member>> channels = new();
    readonly Lock gate = new();
    int memberCount;

    public int MemberCount => Volatile.Read(ref memberCount);

    public async Task RunAsync(string channel, WebSocket socket, CancellationToken stop)
    {
        var me = new Member(socket);
        lock (gate)
        {
            var members = channels.GetOrAdd(channel, _ => []);
            if (members.Count >= MaxMembersPerChannel)
            {
                me = null;
            }
            else
            {
                members.Add(me);
            }
        }
        if (me is null)
        {
            await CloseAsync(socket, WebSocketCloseStatus.PolicyViolation, "channel full");
            return;
        }

        Interlocked.Increment(ref memberCount);
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(stop);
        var writer = WriteLoopAsync(me, cts.Token);
        try
        {
            await ReadLoopAsync(channel, me, cts.Token);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException)
        {
            // The device went away. This is normal for mobile networks.
        }
        finally
        {
            lock (gate)
            {
                if (channels.TryGetValue(channel, out var members))
                {
                    members.Remove(me);
                    if (members.Count == 0) channels.TryRemove(channel, out _);
                }
            }
            me.Outbox.Writer.TryComplete();
            await cts.CancelAsync();
            try { await writer; } catch (Exception e) when (e is OperationCanceledException or WebSocketException) { }
            Interlocked.Decrement(ref memberCount);
            await CloseAsync(socket, WebSocketCloseStatus.NormalClosure, "");
        }
    }

    async Task ReadLoopAsync(string channel, Member me, CancellationToken ct)
    {
        var buffer = new byte[MaxFrameBytes];
        double budget = MaxBytesPerSecond;
        var last = Environment.TickCount64;
        while (!ct.IsCancellationRequested && me.Socket.State == WebSocketState.Open)
        {
            var length = 0;
            ValueWebSocketReceiveResult result;
            do
            {
                if (length == buffer.Length)
                {
                    await CloseAsync(me.Socket, WebSocketCloseStatus.MessageTooBig, "frame too big");
                    return;
                }
                result = await me.Socket.ReceiveAsync(buffer.AsMemory(length), ct);
                if (result.MessageType == WebSocketMessageType.Close) return;
                length += result.Count;
            } while (!result.EndOfMessage);
            if (result.MessageType != WebSocketMessageType.Binary) continue;

            // A token bucket limits the data rate. A frame over the limit is dropped, not
            // queued: old video is of no use, and the sender recovers with a key frame.
            var now = Environment.TickCount64;
            budget = Math.Min(MaxBytesPerSecond * 2.0, budget + (now - last) * (MaxBytesPerSecond / 1000.0));
            last = now;
            if (budget < length) continue;
            budget -= length;

            var frame = buffer.AsSpan(0, length).ToArray();
            Member[] others;
            lock (gate)
            {
                others = channels.TryGetValue(channel, out var members) ? members.Where(m => m != me).ToArray() : [];
            }
            foreach (var other in others)
            {
                if (!other.Outbox.Writer.TryWrite(frame)) log.LogDebug("A slow receiver lost a media frame.");
            }
        }
    }

    static async Task WriteLoopAsync(Member m, CancellationToken ct)
    {
        await foreach (var frame in m.Outbox.Reader.ReadAllAsync(ct))
        {
            await m.Socket.SendAsync(frame, WebSocketMessageType.Binary, true, ct);
        }
    }

    static async Task CloseAsync(WebSocket socket, WebSocketCloseStatus status, string reason)
    {
        if (socket.State is not (WebSocketState.Open or WebSocketState.CloseReceived)) return;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await socket.CloseAsync(status, reason, cts.Token);
        }
        catch (Exception e) when (e is WebSocketException or OperationCanceledException) { }
    }

    sealed class Member(WebSocket socket)
    {
        public WebSocket Socket { get; } = socket;
        public Channel<byte[]> Outbox { get; } = Channel.CreateBounded<byte[]>(new BoundedChannelOptions(OutboxCapacity)
        {
            SingleReader = true,
            FullMode = BoundedChannelFullMode.DropWrite,
        });
    }
}
