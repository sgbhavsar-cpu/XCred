import 'package:flutter/material.dart';

/// The XCred mark — the same image the launcher icon is generated from.
class XCredLogo extends StatelessWidget {
  const XCredLogo({super.key, required this.size});

  final double size;

  @override
  Widget build(BuildContext context) => ClipRRect(
        borderRadius: BorderRadius.circular(size * 0.22),
        child: Image.asset('assets/icon/icon.png', width: size, height: size, excludeFromSemantics: true),
      );
}
