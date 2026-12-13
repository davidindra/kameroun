using System.Security.Cryptography;
using System.Text;
using Kameroun.Ice;

namespace Kameroun.Tests;

public class IceTests
{
    [Fact]
    public void TurnCredentialsUseTheCoturnRestFormat()
    {
        var expires = DateTimeOffset.FromUnixTimeSeconds(1_800_000_000);
        var (user, password) = IceServers.TurnCredentials("secret", expires, "abc");

        Assert.Equal("1800000000:abc", user);
        var expected = Convert.ToBase64String(HMACSHA1.HashData("secret"u8.ToArray(), Encoding.UTF8.GetBytes(user)));
        Assert.Equal(expected, password);
    }

    [Fact]
    public void NoTurnServerWithoutASecret()
    {
        var options = new IceOptions { StunUrls = ["stun:a:3478"], TurnUrls = ["turn:a:3478"] };
        var response = IceServers.Create(options, DateTimeOffset.UtcNow);

        var server = Assert.Single(response.IceServers);
        Assert.Equal(["stun:a:3478"], server.Urls);
    }

    [Fact]
    public void TurnServerHasCredentials()
    {
        var options = new IceOptions { TurnUrls = ["turn:a:3478?transport=udp"], TurnSecret = "s", TurnTtl = TimeSpan.FromHours(1) };
        var now = DateTimeOffset.FromUnixTimeSeconds(1000);
        var response = IceServers.Create(options, now);

        var server = Assert.Single(response.IceServers);
        Assert.StartsWith("4600:", server.Username);
        Assert.NotNull(server.Credential);
        Assert.Equal(4600, response.ExpiresAt);
    }

    [Fact]
    public void HostPlaceholderIsReplaced()
    {
        var options = new IceOptions { StunUrls = ["stun:{host}:3478"] };
        var response = IceServers.Create(options, DateTimeOffset.UtcNow, "example.org");
        Assert.Equal(["stun:example.org:3478"], response.IceServers[0].Urls);
    }
}
