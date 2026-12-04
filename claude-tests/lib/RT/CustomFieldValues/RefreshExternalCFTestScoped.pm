package RT::CustomFieldValues::RefreshExternalCFTestScoped;

# Test-only source (see RefreshExternalCFTest.pm) that can also fetch only
# some categories: ExternalValuesForCategories, each category cached on its
# own, only the categories not cached fetched (one call, logged as
# "fetched N values for CF X category C" for one, "fetched values for CF X
# categories A, B in one call" for several), and ClearCacheForCategories
# ("cache cleared for CF X category C", one line per category).

use strict;
use warnings;
use base qw(RT::CustomFieldValues::RefreshExternalCFTest);
use JSON ();
use Digest::MD5 qw(md5_hex);
use Encode ();

sub SourceDescription { 'RefreshExternalCF test source with per-category fetch (JSON file)' }

sub _category_cache_file {
    my ( $self, $category ) = @_;
    return $self->TestDir . '/cache-cf-' . ( $self->{'__external_cf'} || 0 ) . '-cat-'
        . md5_hex( Encode::encode_utf8($category) ) . '.json';
}

sub _category_values {
    my ( $self, $category ) = @_;
    my $i = 0;
    return [ map { { %$_, sortorder => $i++ } } grep { ( $_->{category} // '' ) eq $category } $self->_entries ];
}

sub ExternalValuesForCategories {
    my ( $self, $categories ) = @_;
    my ( %have, @missing );
    for my $c (@$categories) {
        if ( my $v = $self->_read_json( $self->_category_cache_file($c) ) ) { $have{$c} = $v; next }
        push @missing, $c;
    }
    if (@missing) {
        sleep 4 if $self->_flag('slow');
        die "Test source unavailable\n" if $self->_flag('fail');
        for my $c (@missing) {
            my $v = $self->_category_values($c);
            if ( open my $fh, '>', $self->_category_cache_file($c) ) { print $fh JSON::encode_json($v) }
            $have{$c} = $v;
        }
        $self->_log( @missing == 1
            ? "fetched " . @{ $have{ $missing[0] } } . " values for CF " . $self->_cf_name . " category $missing[0] from the source"
            : "fetched values for CF " . $self->_cf_name . " categories " . join( ', ', @missing ) . " in one call from the source" );
    }
    return [ map { @{ $have{$_} } } @$categories ];
}

sub ClearCacheForCategories {
    my ( $self, $categories ) = @_;
    for my $c (@$categories) {
        unlink $self->_category_cache_file($c);
        $self->_log( "cache cleared for CF " . $self->_cf_name . " category $c" );
    }
}

1;
