<?php

declare(strict_types=1);

/** PHPUnit can include individual shipped entry points outside the conventional src directory. */
function workbenchPhpCoveragePaths(string $root): array
{
    $root = realpath($root);
    if ($root === false) throw new RuntimeException('Missing PHP coverage root');
    $paths = [$root . DIRECTORY_SEPARATOR . 'src' . DIRECTORY_SEPARATOR];
    $config = $root . '/phpunit.xml';
    if (!is_file($config)) $config .= '.dist';
    if (!is_file($config)) return $paths;
    $document = simplexml_load_file($config, options: LIBXML_NONET);
    if ($document === false) throw new RuntimeException('Invalid PHPUnit coverage configuration');
    foreach ($document->xpath('/phpunit/source/include/file') as $file) {
        $relative = trim((string) $file);
        $path = realpath($root . '/' . $relative);
        if ($path === false || !is_file($path) || !str_starts_with($path, $root . DIRECTORY_SEPARATOR)) {
            throw new RuntimeException('PHPUnit source file must exist inside the project: ' . $relative);
        }
        $paths[] = $path;
    }
    return array_unique($paths);
}
