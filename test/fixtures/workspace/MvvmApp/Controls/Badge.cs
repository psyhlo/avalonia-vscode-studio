using Avalonia;
using Avalonia.Controls.Primitives;

namespace MvvmApp.Controls;

public class Badge : TemplatedControl
{
    public static readonly StyledProperty<string?> TextProperty = AvaloniaProperty.Register<Badge, string?>(nameof(Text));
    public string? Text { get => GetValue(TextProperty); set => SetValue(TextProperty, value); }
}
