package RT::CustomFieldValues::RefreshExternalCFTest;

# Test-only "external data source" for RT-Extension-RefreshExternalCF's
# claude-tests. setup.pl installs it into RT's local/lib; it is not part of
# the extension.
#
# Values come from a JSON file standing in for a remote system:
#   <VarPath>/refresh-external-cf-tests/values.json   { "CF name": [ values ] }
# where a value is a name, or { name, category, description, ... }. Each
# field's list is cached in its own file (shared by all RT workers) until
# ClearCache (the refresh button) clears it. Every real fetch and cache
# clear is appended to calls.log in the same directory, which the tests
# read. Switch files in that directory: "slow" (each fetch takes 4
# seconds), "fail" (the source dies), "no-fornames" and "no-clearnames"
# (the source pretends not to have ExternalValuesForNames /
# ClearCacheForNames).
#
# ExternalValuesForNames (what the Query Builder uses) caches each name's
# values in its own file; only the names not cached are fetched, logged as
# "fetched N values for CF X names a, b". ClearCacheForNames drops those
# names' files ("cache cleared for CF X names a, b").

use strict;
use warnings;
use base qw(RT::CustomFieldValues::External);
use JSON ();
use Digest::MD5 qw(md5_hex);
use Encode ();

sub TestDir { ( $RT::VarPath || '/opt/rt/var' ) . '/refresh-external-cf-tests' }
sub _source { $_[0]->TestDir . '/values.json' }
sub _cache_file { $_[0]->TestDir . '/cache-cf-' . ( $_[0]->{'__external_cf'} || 0 ) . '.json' }
sub _flag { -e $_[0]->TestDir . '/' . $_[1] }

sub _read_json {
    my ( undef, $file ) = @_;
    open my $fh, '<', $file or return;
    local $/;
    return eval { JSON::decode_json(<$fh>) };
}

sub _log {
    my ( $self, $msg ) = @_;
    RT->Logger->info("RefreshExternalCFTest: $msg");
    if ( open my $fh, '>>', $self->TestDir . '/calls.log' ) { print $fh "$msg\n" }
}

sub _cf_name { my $cf = $_[0]->CustomFieldObject; $cf ? $cf->Name : '?' }

# The field's entries in values.json, as hashes.
sub _entries {
    my $self = shift;
    my $data = $self->_read_json( $self->_source ) || {};
    my $list = $data->{ $self->_cf_name } || [];
    return map { ref $_ ? {%$_} : { name => $_ } } @$list;
}

sub SourceDescription { 'RefreshExternalCF test source (JSON file)' }

sub ExternalValues {
    my $self = shift;
    if ( my $cached = $self->_read_json( $self->_cache_file ) ) { return $cached }

    sleep 4 if $self->_flag('slow');
    die "Test source unavailable\n" if $self->_flag('fail');

    # RT renders one <optgroup> per run of identical categories, and its
    # cascade filter only uses the first optgroup per label, so keep each
    # category's values contiguous (stable sort by category).
    my @rows = $self->_entries;
    my $n = 0; $_->{_pos} = $n++ for @rows;
    @rows = sort { ( $a->{category} // '' ) cmp ( $b->{category} // '' ) or $a->{_pos} <=> $b->{_pos} } @rows;
    delete $_->{_pos} for @rows;
    my $i = 0;
    my $values = [ map { { %$_, sortorder => $i++ } } @rows ];
    $self->_log( "fetched " . @$values . " values for CF " . $self->_cf_name . " from the source" );

    if ( open my $fh, '>', $self->_cache_file ) { print $fh JSON::encode_json($values) }
    return $values;
}

sub _name_cache_file {
    my ( $self, $name ) = @_;
    return $self->TestDir . '/cache-cf-' . ( $self->{'__external_cf'} || 0 ) . '-name-'
        . md5_hex( Encode::encode_utf8($name) ) . '.json';
}

# Only the values with these names, same format as ExternalValues (with the
# sortorder they'd have in the whole list). Each name cached on its own
# (an empty list for a name the source doesn't have).
sub ExternalValuesForNames {
    my ( $self, $names ) = @_;
    my %seen;
    my @names = grep { defined && !$seen{$_}++ } @{ $names || [] };
    my ( %have, @missing );
    for my $name (@names) {
        if ( my $cached = $self->_read_json( $self->_name_cache_file($name) ) ) { $have{$name} = $cached }
        else { push @missing, $name }
    }
    if (@missing) {
        sleep 4 if $self->_flag('slow');
        die "Test source unavailable\n" if $self->_flag('fail');
        my %want = map { $_ => 1 } @missing;
        my @rows = $self->_entries;
        my $n = 0; $_->{_pos} = $n++ for @rows;
        @rows = sort { ( $a->{category} // '' ) cmp ( $b->{category} // '' ) or $a->{_pos} <=> $b->{_pos} } @rows;
        my $i = 0;
        my @found = grep { $want{ $_->{name} } } map { my %v = %$_; delete $v{_pos}; $v{sortorder} = $i++; \%v } @rows;
        $have{$_} = [] for @missing;
        push @{ $have{ $_->{name} } }, $_ for @found;
        for my $name (@missing) {
            if ( open my $fh, '>', $self->_name_cache_file($name) ) { print $fh JSON::encode_json( $have{$name} ) }
        }
        $self->_log( "fetched " . @found . " values for CF " . $self->_cf_name . " names " . join( ', ', sort @missing ) . " from the source" );
    }
    return [ map { @{ $have{$_} } } @names ];
}

sub ClearCacheForNames {
    my ( $self, $names ) = @_;
    unlink $self->_name_cache_file($_) for @{ $names || [] };
    $self->_log( "cache cleared for CF " . $self->_cf_name . " names " . join( ', ', sort @{ $names || [] } ) );
}

sub can {
    my ( $self, $method ) = @_;
    return undef if $method eq 'ExternalValuesForNames' && ref $self && $self->_flag('no-fornames');
    return undef if $method eq 'ClearCacheForNames'     && ref $self && $self->_flag('no-clearnames');
    return $self->SUPER::can($method);
}

sub ClearCache {
    my $self = shift;
    unlink $self->_cache_file;
    $self->_log( "cache cleared for CF " . $self->_cf_name );
}

1;
