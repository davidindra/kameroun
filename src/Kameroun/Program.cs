using System.Net;
using System.Threading.RateLimiting;
using Kameroun.Ice;
using Kameroun.Signaling;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Net.Http.Headers;

var builder = WebApplication.CreateBuilder(args);
var config = builder.Configuration;

builder.Services.AddSingleton<SignalingHub>();
builder.Services.AddSingleton(IceOptions.FromConfiguration(config));
builder.Services.AddSingleton(TimeProvider.System);

// Behind a reverse proxy, the client address comes from X-Forwarded-For.
// Trust the header only when the operator tells us to (KAMEROUN_TRUST_PROXY=true).
var trustProxy = string.Equals(config["KAMEROUN_TRUST_PROXY"], "true", StringComparison.OrdinalIgnoreCase);
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
    if (trustProxy)
    {
        o.KnownIPNetworks.Clear();
        o.KnownProxies.Clear();
    }
});

builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.AddPolicy("per-address", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ctx.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(1) }));
});

var app = builder.Build();

app.UseForwardedHeaders();
app.Use(async (ctx, next) =>
{
    var h = ctx.Response.Headers;
    h["X-Content-Type-Options"] = "nosniff";
    h["Referrer-Policy"] = "no-referrer";
    h["X-Frame-Options"] = "DENY";
    h["Permissions-Policy"] = "camera=(self), microphone=(self), fullscreen=(self), screen-wake-lock=(self)";
    h["Content-Security-Policy"] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; " +
        "media-src 'self' blob:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; " +
        "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
    await next();
});
app.UseRateLimiter();
app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(20) });

app.MapGet("/api/health", (SignalingHub hub) => Results.Ok(new { status = "ok", connections = hub.ConnectionCount }));

app.MapGet("/api/ice", (IceOptions options, TimeProvider time, HttpContext ctx) =>
{
    ctx.Response.Headers.CacheControl = "no-store";
    return Results.Ok(IceServers.Create(options, time.GetUtcNow(), ctx.Request.Host.Host));
}).RequireRateLimiting("per-address");

app.Map("/ws", async (HttpContext ctx, SignalingHub hub) =>
{
    if (!ctx.WebSockets.IsWebSocketRequest) return Results.BadRequest();

    // A cross-site page must not use the signaling server of this instance.
    var origin = ctx.Request.Headers.Origin.ToString();
    if (origin.Length > 0 && (!Uri.TryCreate(origin, UriKind.Absolute, out var originUri)
            || !string.Equals(originUri.Authority, ctx.Request.Host.Value, StringComparison.OrdinalIgnoreCase)))
        return Results.StatusCode(StatusCodes.Status403Forbidden);

    var address = ctx.Connection.RemoteIpAddress?.ToString() ?? IPAddress.None.ToString();
    if (!hub.TryReserveAddress(address)) return Results.StatusCode(StatusCodes.Status429TooManyRequests);
    try
    {
        using var socket = await ctx.WebSockets.AcceptWebSocketAsync();
        await hub.RunAsync(socket, ctx.RequestAborted);
    }
    finally
    {
        hub.ReleaseAddress(address);
    }
    return Results.Empty;
});

// The web client is a single-page application. Vite puts a content hash into the names of
// the files in /assets/, thus the browser can keep them for a long time.
app.UseDefaultFiles();
app.UseStaticFiles(new StaticFileOptions
{
    OnPrepareResponse = ctx =>
    {
        var path = ctx.Context.Request.Path.Value ?? "";
        ctx.Context.Response.Headers[HeaderNames.CacheControl] = path.StartsWith("/assets/", StringComparison.Ordinal)
            ? "public, max-age=31536000, immutable"
            : "no-cache";
    },
});
app.MapFallback(async ctx =>
{
    if (ctx.Request.Path.StartsWithSegments("/api") || ctx.Request.Path.StartsWithSegments("/ws"))
    {
        ctx.Response.StatusCode = StatusCodes.Status404NotFound;
        return;
    }
    var index = Path.Combine(app.Environment.WebRootPath ?? "wwwroot", "index.html");
    if (!File.Exists(index))
    {
        ctx.Response.StatusCode = StatusCodes.Status503ServiceUnavailable;
        await ctx.Response.WriteAsync("The web client is not built. Run 'npm run build' in web/.");
        return;
    }
    ctx.Response.ContentType = "text/html; charset=utf-8";
    ctx.Response.Headers.CacheControl = "no-cache";
    await ctx.Response.SendFileAsync(index);
});

app.Run();

/// <summary>The entry point class. The tests use it with WebApplicationFactory.</summary>
public partial class Program;
