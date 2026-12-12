using System.Diagnostics.CodeAnalysis;
using System.Runtime.CompilerServices;

namespace LeseLang.Operations;

/// <summary>Application-declared reason for an interrupted Effect. No commit status is implied.</summary>
public sealed record OperationInterruption(string Operation, int RequestId, string Code);

/// <summary>Explicit host interruption. A prior or in-flight mutation may already have committed.</summary>
public sealed class OperationInterruptedException : InvalidOperationException
{
    internal string Session { get; }
    public OperationInterruption Interruption { get; }

    internal OperationInterruptedException(string session, OperationInterruption interruption)
        : base("Operation interrupted. The host outcome is uncertain.")
    {
        Session = session;
        Interruption = interruption;
    }
}

/// <summary>One handler invocation. Use Commit for synchronous mutations after awaited work.</summary>
public sealed class OperationContext
{
    private readonly Func<bool> allows;
    private readonly object gate = new();
    private bool closed;
    private bool checking;
    private bool committing;
    public CancellationToken CancellationToken { get; }

    internal OperationContext(CancellationToken cancellation, Func<bool> allows)
    {
        CancellationToken = cancellation;
        this.allows = allows;
    }

    internal sealed class Interrupted(CancellationToken owner, string code) : InvalidOperationException("Operation interrupted.")
    {
        internal CancellationToken Owner { get; } = owner;
        internal string Code { get; } = code;
    }

    /// <summary>Close this handler and throw with a public Lese identifier. Let the exception propagate.</summary>
    [DoesNotReturn]
    public void Interrupt(string code)
    {
        lock (gate)
        {
            if (closed) throw new InvalidOperationException("Operation context unavailable.");
            closed = true;
            CancellationToken.ThrowIfCancellationRequested();
            if (!OperationRegistry.Identifier(code)) throw new ArgumentException("Invalid interruption code.", nameof(code));
            throw new Interrupted(CancellationToken, code);
        }
    }

    internal void CheckAuthority()
    {
        lock (gate)
        {
            if (closed || checking) throw new InvalidOperationException("Operation context unavailable.");
            checking = true;
            try
            {
                CancellationToken.ThrowIfCancellationRequested();
                if (!allows()) throw new UnauthorizedAccessException("Operation grant revoked.");
                if (closed) throw new InvalidOperationException("Operation context unavailable.");
                CancellationToken.ThrowIfCancellationRequested();
            }
            catch { closed = true; throw; }
            finally { checking = false; }
        }
    }

    /// <summary>Checks the current grant and executes one synchronous application mutation.</summary>
    public void Commit(Action mutation)
    {
        ArgumentNullException.ThrowIfNull(mutation);
        if (mutation.GetInvocationList().Length != 1
            || mutation.Method.IsDefined(typeof(AsyncStateMachineAttribute), false))
            throw new ArgumentException("Commit requires one synchronous mutation.", nameof(mutation));
        lock (gate)
        {
            if (committing) throw new InvalidOperationException("Nested operation commit.");
            CheckAuthority();
            committing = true;
            try { mutation(); }
            finally { committing = false; }
        }
    }

    internal void Close()
    {
        lock (gate) { closed = true; }
    }

    internal void Complete()
    {
        lock (gate)
        {
            CheckAuthority();
            closed = true;
        }
    }
}
