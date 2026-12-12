using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;

namespace ControlMe.Agent.Core;

/// <summary>Terminal outcome of one executed command, kept until its ack
/// has landed on the backend.</summary>
public sealed record StoredOutcome(
    CommandStatus Status, string Message, Dictionary<string, object>? Result);

/// <summary>
/// Persists executed-command outcomes so a lost terminal ack cannot cause
/// a second execution (protocol: the command id is the idempotency key).
/// The outcome is written BEFORE the terminal ack is sent; if that ack
/// fails, the next poll finds the command still actionable, re-acks this
/// stored outcome, and only then forgets it. Mirrors the Android agent's
/// cmd_outcome store. Entries older than 7 days are pruned — commands
/// expire long before that, so a stale entry can never match a live row.
/// </summary>
public sealed class CommandOutcomeStore
{
    private const int MaxEntries = 500;
    private static readonly TimeSpan MaxAge = TimeSpan.FromDays(7);

    private readonly string _path;
    private readonly object _lock = new();
    private Dictionary<Guid, Entry> _entries;

    private sealed class Entry
    {
        public string Status { get; set; } = string.Empty;
        public string Message { get; set; } = string.Empty;
        public string? ResultJson { get; set; }
        public DateTimeOffset StoredAt { get; set; }
    }

    public CommandOutcomeStore()
    {
        var dir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "ControlMe");
        Directory.CreateDirectory(dir);
        _path = Path.Combine(dir, "command-outcomes.json");
        _entries = Load();
    }

    public StoredOutcome? Get(Guid commandId)
    {
        lock (_lock)
        {
            if (!_entries.TryGetValue(commandId, out var e)) return null;
            var status = e.Status == "failed" ? CommandStatus.Failed : CommandStatus.Success;
            Dictionary<string, object>? result = null;
            if (e.ResultJson is not null)
            {
                try { result = JsonSerializer.Deserialize<Dictionary<string, object>>(e.ResultJson); }
                catch { result = null; }
            }
            return new StoredOutcome(status, e.Message, result);
        }
    }

    public void Put(Guid commandId, CommandStatus status, string message,
        Dictionary<string, object>? result)
    {
        lock (_lock)
        {
            _entries[commandId] = new Entry
            {
                Status = status.ToString().ToLowerInvariant(),
                Message = message,
                ResultJson = result is null ? null : JsonSerializer.Serialize(result),
                StoredAt = DateTimeOffset.UtcNow,
            };
            Prune();
            Save();
        }
    }

    public void Remove(Guid commandId)
    {
        lock (_lock)
        {
            if (_entries.Remove(commandId)) Save();
        }
    }

    private Dictionary<Guid, Entry> Load()
    {
        try
        {
            if (!File.Exists(_path)) return new();
            var loaded = JsonSerializer.Deserialize<Dictionary<Guid, Entry>>(
                File.ReadAllText(_path));
            return loaded ?? new();
        }
        catch
        {
            // A corrupt store must not stop the agent: worst case a
            // command whose ack was lost re-executes once (commands are
            // idempotent by design), which beats not running at all.
            return new();
        }
    }

    private void Save()
    {
        // Write-then-replace so a crash mid-write cannot truncate the store.
        var tmp = _path + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(_entries));
        File.Move(tmp, _path, overwrite: true);
    }

    private void Prune()
    {
        var cutoff = DateTimeOffset.UtcNow - MaxAge;
        foreach (var id in _entries.Where(kv => kv.Value.StoredAt < cutoff)
                     .Select(kv => kv.Key).ToList())
            _entries.Remove(id);
        while (_entries.Count > MaxEntries)
            _entries.Remove(_entries.MinBy(kv => kv.Value.StoredAt).Key);
    }
}
