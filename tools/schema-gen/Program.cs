// Reflects over the Avalonia assemblies referenced by this project and writes a compact JSON schema used by
// the extension for AXAML IntelliSense, hovers and validation.
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using Avalonia;
using Avalonia.Controls;
using Avalonia.Headless;
using Avalonia.Interactivity;
using Avalonia.Metadata;
using Avalonia.Controls.Metadata;

const string AvaloniaXmlns = "https://github.com/avaloniaui";
var output = args.Length > 0 ? args[0] : "avalonia-schema.json";

// Some static constructors need platform services (cursors, fonts): run a headless platform first.
AppBuilder.Configure<Application>().UseHeadless(new Avalonia.Headless.AvaloniaHeadlessPlatformOptions()).SetupWithoutStarting();

// Load every Avalonia assembly that ships with the referenced packages.
var baseDir = AppContext.BaseDirectory;
var assemblies = Directory.GetFiles(baseDir, "Avalonia*.dll")
    .Select(path => { try { return Assembly.LoadFrom(path); } catch { return null; } })
    .Where(a => a != null)
    .Cast<Assembly>()
    .ToList();

// Namespaces mapped to the default AXAML namespace.
var mappedNamespaces = new HashSet<string>(assemblies
    .SelectMany(a => a.GetCustomAttributes<XmlnsDefinitionAttribute>())
    .Where(attr => attr.XmlNamespace == AvaloniaXmlns)
    .Select(attr => attr.ClrNamespace));

// XML documentation, keyed by member id ("T:Avalonia.Controls.Button").
var docs = new Dictionary<string, string>();
foreach (var assembly in assemblies)
{
    var xmlPath = FindXmlDoc(assembly);
    if (xmlPath == null) continue;
    foreach (var member in XDocument.Load(xmlPath).Descendants("member"))
    {
        var name = member.Attribute("name")?.Value;
        var summary = member.Element("summary");
        if (name == null || summary == null) continue;
        docs[name] = Clean(summary);
    }
}

Type[] SafeTypes(Assembly a)
{
    try { return a.GetExportedTypes(); }
    catch (ReflectionTypeLoadException e) { return e.Types.Where(t => t != null && t.IsPublic).ToArray()!; }
}

var allTypes = assemblies.SelectMany(SafeTypes)
    .Where(t => t.Namespace != null && mappedNamespaces.Contains(t.Namespace) && !t.IsNested && !t.IsGenericTypeDefinition)
    .ToList();

// Run static constructors so every AvaloniaProperty is registered.
foreach (var type in allTypes)
{
    try { RuntimeHelpers.RunClassConstructor(type.TypeHandle); } catch { }
}

var types = new SortedDictionary<string, object>(StringComparer.Ordinal);
var enums = new SortedDictionary<string, string[]>(StringComparer.Ordinal);

string TypeName(Type t)
{
    if (Nullable.GetUnderlyingType(t) is { } inner) return TypeName(inner) + "?";
    if (t.IsGenericType)
    {
        var tick = t.Name.IndexOf('`');
        var baseName = tick >= 0 ? t.Name[..tick] : t.Name;
        return baseName + "<" + string.Join(",", t.GetGenericArguments().Select(TypeName)) + ">";
    }
    return t.Name;
}

void NoteEnum(Type t)
{
    var e = Nullable.GetUnderlyingType(t) ?? t;
    if (e.IsEnum && !enums.ContainsKey(e.Name)) enums[e.Name] = Enum.GetNames(e);
}

string? Doc(string id) => docs.TryGetValue(id, out var d) ? d : null;

var included = new Dictionary<string, Type>();

// `mapped`: the type is in a namespace of the default AXAML xmlns. Base types from other namespaces
// (Avalonia.Interactivity.Interactive, Avalonia.Layout.Layoutable…) are included for inheritance only.
void AddType(Type type, bool mapped)
{
    if (type.IsEnum) { NoteEnum(type); return; }
    var isStatic = type.IsAbstract && type.IsSealed;
    if (mapped && !typeof(AvaloniaObject).IsAssignableFrom(type) && !IsXamlUsable(type) && !isStatic) return;
    if (types.ContainsKey(type.Name)) return; // first wins on (rare) name clashes
    if (isStatic && !HasAttachedFields(type)) return;
    included[type.Name] = type;

    var props = new SortedDictionary<string, object>(StringComparer.Ordinal);
    var attached = new SortedDictionary<string, object>(StringComparer.Ordinal);
    var events = new SortedDictionary<string, object>(StringComparer.Ordinal);

    if (typeof(AvaloniaObject).IsAssignableFrom(type) || isStatic)
    try
    {
        // Public static AvaloniaProperty fields declared on the type: styled/direct properties it owns and
        // attached properties it defines (including static owners such as Design).
        foreach (var field in type.GetFields(BindingFlags.Public | BindingFlags.Static | BindingFlags.DeclaredOnly))
        {
            if (!typeof(AvaloniaProperty).IsAssignableFrom(field.FieldType) || field.GetValue(null) is not AvaloniaProperty p) continue;
            NoteEnum(p.PropertyType);
            if (p.IsAttached)
            {
                // AddOwner'd attached properties (TextBlock.FontSize from TextElement) are normal attributes on this type.
                var kind = p.OwnerType == type ? "attached" : "shared";
                attached[p.Name] = Prop(TypeName(p.PropertyType), kind, Doc($"F:{type.FullName}.{field.Name}") ?? Doc($"M:{type.FullName}.Get{p.Name}(Avalonia.AvaloniaObject)"));
            }
            else if (p.OwnerType == type && !p.IsReadOnly)
            {
                props[p.Name] = Prop(TypeName(p.PropertyType), p.IsDirect ? "direct" : "styled", Doc($"P:{type.FullName}.{p.Name}") ?? Doc($"F:{type.FullName}.{field.Name}"));
            }
        }
    }
    catch (Exception ex)
    {
        Console.Error.WriteLine($"warning: {type.Name}: {ex.GetBaseException().Message}");
    }
    // Settable CLR properties and collections (RowDefinitions, Styles, Items…).
    foreach (var p in type.GetProperties(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
    {
        if (props.ContainsKey(p.Name) || attached.ContainsKey(p.Name) || p.GetIndexParameters().Length > 0) continue;
        var settable = p.SetMethod?.IsPublic == true;
        var collection = !settable && typeof(System.Collections.IList).IsAssignableFrom(p.PropertyType);
        if (!settable && !collection) continue;
        if (p.GetCustomAttribute<ObsoleteAttribute>() != null) continue;
        NoteEnum(p.PropertyType);
        props[p.Name] = Prop(TypeName(p.PropertyType), collection ? "collection" : "clr", Doc($"P:{type.FullName}.{p.Name}"));
    }
    foreach (var e in type.GetEvents(BindingFlags.Public | BindingFlags.Instance | BindingFlags.DeclaredOnly))
    {
        var handlerArgs = e.EventHandlerType?.GetMethod("Invoke")?.GetParameters().ElementAtOrDefault(1)?.ParameterType;
        events[e.Name] = new { args = handlerArgs != null ? TypeName(handlerArgs) : "EventArgs", doc = Doc($"E:{type.FullName}.{e.Name}") };
    }

    var pseudo = type.GetCustomAttributes<PseudoClassesAttribute>(false).SelectMany(a => a.PseudoClasses).Distinct().ToArray();
    var content = type.GetProperties(BindingFlags.Public | BindingFlags.Instance)
        .FirstOrDefault(p => p.GetCustomAttribute<ContentAttribute>() != null)?.Name;
    // XAML can also use constructors taking IServiceProvider/Uri (StyleInclude, ResourceInclude).
    var instantiable = mapped && !type.IsAbstract && !type.IsInterface && type.GetConstructors().Length > 0;

    types[type.Name] = new
    {
        ns = type.Namespace,
        @base = type.BaseType != null && type.BaseType != typeof(object) ? type.BaseType.Name : null,
        create = instantiable ? (bool?)null : false,
        control = typeof(Control).IsAssignableFrom(type) ? (bool?)true : null,
        content,
        doc = Doc($"T:{type.FullName}"),
        pseudo = pseudo.Length > 0 ? pseudo : null,
        props = props.Count > 0 ? props : null,
        attached = attached.Count > 0 ? attached : null,
        events = events.Count > 0 ? events : null,
    };
}

foreach (var type in allTypes.OrderBy(t => t.Name, StringComparer.Ordinal).ThenBy(t => t.FullName, StringComparer.Ordinal))
{
    AddType(type, true);
}
// Complete inheritance chains with base types from unmapped namespaces.
foreach (var type in included.Values.ToList())
{
    for (var b = type.BaseType; b != null && b != typeof(object); b = b.BaseType)
    {
        if (!b.IsGenericType && !included.ContainsKey(b.Name))
        {
            try { RuntimeHelpers.RunClassConstructor(b.TypeHandle); } catch { }
            AddType(b, false);
        }
    }
}

var schema = new
{
    avaloniaVersion = typeof(AvaloniaObject).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion.Split('+')[0],
    generated = DateTime.UtcNow.ToString("yyyy-MM-dd"),
    types,
    enums,
};
var json = JsonSerializer.Serialize(schema, new JsonSerializerOptions
{
    DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull,
});
File.WriteAllText(output, json);
Console.WriteLine($"Wrote {types.Count} types and {enums.Count} enums ({json.Length / 1024} KB) to {Path.GetFullPath(output)}");

static object Prop(string type, string kind, string? doc) => new { type, kind, doc };

static bool HasAttachedFields(Type t) =>
    t.GetFields(BindingFlags.Public | BindingFlags.Static | BindingFlags.DeclaredOnly).Any(f => typeof(AvaloniaProperty).IsAssignableFrom(f.FieldType));

// Plain CLR classes usable in XAML: Setter, KeyBinding, Animation, KeyFrame, DataTemplate, StyleInclude…
static bool IsXamlUsable(Type t) =>
    t.IsClass && !(t.IsAbstract && t.IsSealed) && !t.IsInterface &&
    !typeof(Attribute).IsAssignableFrom(t) && !typeof(Exception).IsAssignableFrom(t) && !typeof(EventArgs).IsAssignableFrom(t) &&
    !typeof(Delegate).IsAssignableFrom(t) &&
    (t.GetConstructors().Length > 0 || t.IsAbstract) &&
    t.GetProperties(BindingFlags.Public | BindingFlags.Instance).Any(p => p.SetMethod?.IsPublic == true || typeof(System.Collections.IList).IsAssignableFrom(p.PropertyType));

static string? FindXmlDoc(Assembly assembly)
{
    var local = Path.ChangeExtension(assembly.Location, ".xml");
    if (File.Exists(local)) return local;
    // Fall back to the NuGet package folder (lib/<tfm>/Name.xml).
    var name = assembly.GetName();
    var packages = Environment.GetEnvironmentVariable("NUGET_PACKAGES") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nuget", "packages");
    foreach (var package in new[] { name.Name!.ToLowerInvariant(), "avalonia", "avalonia.controls.datagrid", "avalonia.controls.colorpicker" })
    {
        var dir = Path.Combine(packages, package);
        if (!Directory.Exists(dir)) continue;
        var match = Directory.GetFiles(dir, name.Name + ".xml", SearchOption.AllDirectories)
            .Where(f => f.Contains($"{Path.DirectorySeparatorChar}lib{Path.DirectorySeparatorChar}"))
            .OrderByDescending(f => f)
            .FirstOrDefault();
        if (match != null) return match;
    }
    return null;
}

static string Clean(XElement summary)
{
    // <see cref="T:Avalonia.Controls.Button"/> → Button; collapse whitespace; keep it short.
    foreach (var see in summary.Descendants().Where(e => e.Name == "see" || e.Name == "paramref" || e.Name == "typeparamref").ToList())
    {
        var reference = see.Attribute("cref")?.Value ?? see.Attribute("name")?.Value ?? see.Attribute("langword")?.Value ?? "";
        see.ReplaceWith(new XText(reference.Contains(':') ? reference[(reference.IndexOf(':') + 1)..].Split('.').Last().Split('(')[0] : reference));
    }
    var text = Regex.Replace(summary.Value, @"\s+", " ").Trim();
    return text.Length > 300 ? text[..297] + "…" : text;
}
