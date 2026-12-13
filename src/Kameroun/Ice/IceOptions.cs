using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Serialization;

namespace Kameroun.Ice;

/// <summary>The STUN and TURN servers that the clients use to make WebRTC connections.</summary>
internal sealed class IceOptions
{
    public string[] StunUrls { get; init; } = [];
    public string[] TurnUrls { get; init; } = [];

    /// <summary>The shared secret of the TURN server (coturn "static-auth-secret").</summary>
    public string? TurnSecret { get; init; }

    /// <summary>How long the TURN credentials stay valid.</summary>
    public TimeSpan TurnTtl { get; init; } = TimeSpan.FromHours(48);

    public static IceOptions FromConfiguration(IConfiguration config)
    {
        static string[] List(string? value) =>
            (value ?? "").Split([',', ' ', '\n'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);

        var hours = double.TryParse(config["KAMEROUN_TURN_TTL_HOURS"], System.Globalization.CultureInfo.InvariantCulture, out var h) && h > 0 ? h : 48;
        return new IceOptions
        {
            StunUrls = List(config["KAMEROUN_STUN_URLS"]),
            TurnUrls = List(config["KAMEROUN_TURN_URLS"]),
            TurnSecret = string.IsNullOrWhiteSpace(config["KAMEROUN_TURN_SECRET"]) ? null : config["KAMEROUN_TURN_SECRET"],
            TurnTtl = TimeSpan.FromHours(hours),
        };
    }
}

/// <summary>Makes the "iceServers" list for RTCPeerConnection.</summary>
internal static class IceServers
{
    public sealed record Server(
        string[] Urls,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Username = null,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Credential = null);

    public sealed record Response(Server[] IceServers, long ExpiresAt);

    /// <param name="host">
    /// The host name of the request. It replaces "{host}" in the URLs, thus one configuration
    /// works for all names of the server (for example a LAN name and a public name).
    /// </param>
    public static Response Create(IceOptions options, DateTimeOffset now, string? host = null)
    {
        string[] Urls(string[] urls) => host is null ? urls : urls.Select(u => u.Replace("{host}", host)).ToArray();

        var servers = new List<Server>();
        if (options.StunUrls.Length > 0) servers.Add(new Server(Urls(options.StunUrls)));

        var expires = now + options.TurnTtl;
        if (options.TurnUrls.Length > 0 && options.TurnSecret is not null)
        {
            var (user, password) = TurnCredentials(options.TurnSecret, expires);
            servers.Add(new Server(Urls(options.TurnUrls), user, password));
        }
        return new Response(servers.ToArray(), expires.ToUnixTimeSeconds());
    }

    /// <summary>
    /// Makes temporary TURN credentials (the "TURN REST API" of coturn, use-auth-secret).
    /// The user name is "expiry:random". The password is base64(HMAC-SHA1(secret, user name)).
    /// The TURN server calculates the same value, thus the server keeps no user list.
    /// </summary>
    public static (string User, string Password) TurnCredentials(string secret, DateTimeOffset expires, string? id = null)
    {
        id ??= Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6));
        var user = $"{expires.ToUnixTimeSeconds()}:{id}";
        var mac = HMACSHA1.HashData(Encoding.UTF8.GetBytes(secret), Encoding.UTF8.GetBytes(user));
        return (user, Convert.ToBase64String(mac));
    }
}
