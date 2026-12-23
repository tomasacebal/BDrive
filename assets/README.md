# BDrive — Asset pack

Identidad basada en el logotipo de referencia. Los SVG se reconstruyeron como trazados geométricos y curvas editables, sin imágenes incrustadas ni dependencias tipográficas. Los PNG se exportaron desde esos vectores. La vectorización es una recreación manual, no una digitalización exacta de cada píxel.

## Carpetas
- **brand/**: logo horizontal, símbolo, wordmark, variantes claras, oscuras, monocromáticas y currentColor; PNG transparentes, paleta CSS y JSON.
- **web/public/**: favicon SVG, favicon ICO multirresolución, PNG de 16 a 512 px, Apple Touch Icon, PWA icons, máscara segura, web manifest y OG 1200 × 630.
- **web/integration/**: fragmento HTML y ejemplo de metadata para Next.js App Router.
- **mobile/ios/**: AppIcon 1024 × 1024 opaco y catálogo de assets universal para Xcode moderno.
- **mobile/android/**: iconos por densidad y recursos adaptativos API 26+.
- **app/**: iconos cuadrados claros, oscuros, transparentes y maskable en SVG y PNG.
- **desktop/**: PNG e ICO multirresolución.

## Integración web y Next.js
1. Copiar el contenido de web/public/ a public/ de tu proyecto. Archivos y carpetas deben conservar sus nombres.
2. En HTML convencional, usar web/integration/head.html; en Next.js App Router, copiar las exportaciones de web/integration/nextjs-metadata.ts a app/layout.tsx, conservando tu configuración existente. Eliminar o sustituir favicons/manifest de convención de archivos que entren en conflicto.
3. Para el logo de navegación, copiar brand/svg/bdrive-logo.svg a public/brand/ y usar <img src="/brand/bdrive-logo.svg" alt="BDrive" />. Para fondos oscuros usar la variante -dark o -white.
4. Personalizar start_url, scope e id del manifest si la app no se despliega en la raíz. El manifest no agrega por sí solo soporte offline. Configurar HTTPS y los requisitos de instalación de la PWA.
5. Sustituir https://example.com por el dominio real en OG metadata.

## Mobile
- iOS: importar AppIcon.appiconset al catálogo de assets y elegir AppIcon como icono de aplicación. El PNG principal no tiene canal alfa. En Xcode antiguo puede necesitarse un catálogo con tamaños individuales.
- Android: copiar mobile/android/res/ a app/src/main/res/; usar android:icon="@mipmap/ic_launcher" en AndroidManifest.xml. Los recursos adaptativos son separados del fallback por densidad.

## Paleta
| Color | Hex |
|---|---|
| Rojo principal | #DE1436 |
| Escarlata | #E2143C |
| Carmesí | #BE0C2F |
| Borgoña | #900B28 |
| Fondo claro | #FFFFFF |
| Fondo oscuro | #17171B |

## Uso
Usar el símbolo solo para favicons, avatars y superficies cuadradas, y el logotipo horizontal en cabeceras. No estirar ni alterar su proporción. Para tamaños pequeños se recomienda el símbolo a color. Para máscaras de PWA usar los iconos maskable, con margen de seguridad. Si la marca se publicará comercialmente, verificar la autorización correspondiente por su parecido con el símbolo de Drive.
