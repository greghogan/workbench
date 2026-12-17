use strict;
use warnings;
use Carton::CLI;
use Carton::Builder;
use Menlo::CLI::Compat;

# Carton's cached mode otherwise tries remote mirrors if a local archive is missing.
{
    no warnings 'redefine';
    *Carton::Builder::effective_mirrors = sub {
        # Menlo prefixes POSIX paths on its own. Drive-letter paths also need a file URI.
        return Carton::Mirror->new( 'file://' . $_[0]->mirror->url );
    };
    *Menlo::CLI::Compat::mirror = sub {
        my ( $client, $uri, $destination ) = @_;
        die "CPAN deployment requires a local mirror\n" unless $uri =~ m{\Afile:/};
        return $client->file_mirror( $uri, $destination );
    };
}

exit Carton::CLI->new->run(@ARGV);
