using System;
using Avalonia.Controls;

namespace MvvmApp.Controls;

public interface IClock { DateTime Now { get; } }

public class ServiceCard : Control
{
    public ServiceCard(IClock clock) { _ = clock ?? throw new ArgumentNullException(nameof(clock)); }
}
