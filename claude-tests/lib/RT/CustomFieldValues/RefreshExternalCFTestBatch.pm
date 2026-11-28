package RT::CustomFieldValues::RefreshExternalCFTestBatch;

# Test-only source (see RefreshExternalCFTest.pm) that fetches several
# categories in one call: ExternalValuesForCategories. Categories already
# cached aren't fetched again.

use strict;
use warnings;
use base qw(RT::CustomFieldValues::RefreshExternalCFTestScoped);
use JSON ();

sub SourceDescription { 'RefreshExternalCF test source with batched per-category fetch (JSON file)' }

sub ExternalValuesForCategories {
    my ( $self, $categories ) = @_;
    my ( %have, @missing );
    for my $c (@$categories) {
        if ( my $v = $self->_read_json( $self->_category_cache_file($c) ) ) { $have{$c} = $v; next }
        push @missing, $c;
    }
    if (@missing) {
        die "Test source unavailable\n" if $self->_flag('fail');
        for my $c (@missing) {
            my $v = $self->_category_values($c);
            if ( open my $fh, '>', $self->_category_cache_file($c) ) { print $fh JSON::encode_json($v) }
            $have{$c} = $v;
        }
        $self->_log( "fetched values for CF " . $self->_cf_name . " categories " . join( ', ', @missing ) . " in one call from the source" );
    }
    return [ map { @{ $have{$_} } } @$categories ];
}

1;
