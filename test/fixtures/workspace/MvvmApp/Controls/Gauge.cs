using Avalonia;
using Avalonia.Controls;
using Avalonia.Media;

namespace MvvmApp.Controls;

public class Gauge : Control
{
    public static readonly StyledProperty<double> ValueProperty = AvaloniaProperty.Register<Gauge, double>(nameof(Value), 0.6);
    public double Value { get => GetValue(ValueProperty); set => SetValue(ValueProperty, value); }

    public override void Render(DrawingContext context)
    {
        var bounds = new Rect(Bounds.Size);
        context.DrawEllipse(Brushes.LightGray, null, bounds.Center, bounds.Width / 2, bounds.Height / 2);
        context.DrawRectangle(Brushes.OrangeRed, null, new Rect(0, bounds.Height - 6, bounds.Width * Value, 6));
    }
}
